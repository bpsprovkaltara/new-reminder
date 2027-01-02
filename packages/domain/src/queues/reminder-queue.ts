import { randomBytes } from 'node:crypto';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import { BULLMQ_PREFIX, duplicateRedis } from '../infra/redis';
import { throttleSend } from '../infra/outbound-throttle';
import {
  PRIORITY_URGENT,
  allocateWaveSlot,
  computeWaveRelativeExpiresAt,
  type OutboundPriority,
} from '../infra/wave-pool';
import { isReachOutBlocked } from '../infra/reachout-suppression';
import { tryAcquireFailureAlertCooldown } from '../infra/failure-alert-cooldown';
import { env } from '../config/env';
import { defaults } from '../config/defaults';
import { getCurrentDate } from '../config/time';
import * as db from '../db/database';
import type { ReminderDefinition } from '../db/types';
import { wa } from '../modules/whatsapp';
import { emitReminderSent } from '../modules/reminder-events';
import {
  getDeliveryForWorker,
  isDeliveryFinal,
  recordDeliveryOutcome,
} from '../modules/reminder-delivery';
import { operationalSettings } from '../services/operational-settings.service';
import {
  DEFAULT_BOT_ID,
  resolveDefaultSenderBotId,
  resolveJobSender,
} from '../services/whatsapp-bot.service';
import {
  resolveEffectiveReminderPolicy,
  type ReminderPolicySettings,
} from '../services/reminder-schedule.service';
import { buildBotVcard } from '../services/vcard.service';
import { logQueue as logger } from '../logger';
import { metrics } from '../metrics';

export const REMINDER_QUEUE_NAME = 'reminder-outbound';

let botUnavailableRecheckDelayMs = 5_000;

async function deferJobUntilBotAvailable(
  job: Job<ReminderJobPayload>,
  token: string | undefined,
  expiresAtMs: number,
  reason: string,
): Promise<never> {
  const remainingMs = expiresAtMs - Date.now();
  if (token && remainingMs > 0) {
    const delayMs = Math.max(50, Math.min(remainingMs, botUnavailableRecheckDelayMs));
    await job.moveToDelayed(Date.now() + delayMs, token);
    throw new DelayedError();
  }
  throw new Error(reason);
}

export type ReminderJobPayload =
  | {
      kind: 'initial';
      phone: string;
      reminderId: string;
      name: string;
      maxFollowups: number;
      date: string;
      expiresAtMs: number;
      deliveryId?: string;
      botId?: string;
      /** Test send (dashboard, #remindertest): starts no Follow-up chain. */
      adhoc?: boolean;
      priority?: OutboundPriority;
      waveIndex?: number;
      scheduledReleaseAtMs?: number;
      trusted?: boolean;
    }
  | {
      kind: 'followup';
      phone: string;
      reminderId: string;
      date: string;
      idempotencyKey: string;
      message: string;
      expiresAtMs: number;
      maxFollowups: number;
      name: string;
      reminderTitle: string;
      prevFollowupCount: number;
      deliveryId?: string;
      botId?: string;
      priority?: OutboundPriority;
      waveIndex?: number;
      scheduledReleaseAtMs?: number;
      trusted?: boolean;
    }
  | {
      kind: 'health_report';
      date: string;
      slotKey: string;
      report: string;
      expiresAtMs: number;
      botId?: string;
    }
  | {
      kind: 'activation_invite';
      phone: string;
      name: string;
      expiresAtMs: number;
      botId?: string;
    }
  | {
      kind: 'personal_autopause_notice';
      phone: string;
      reminderId: string;
      title: string;
      streak: number;
      expiresAtMs: number;
      botId?: string;
    };

function buildInitialMessage(reminder: ReminderDefinition, name: string, maxFollowups: number): string {
  return reminder.messageTemplate
    .replace(/\{name\}/g, name || reminder.id)
    .replace(/\{title\}/g, reminder.title)
    .replace(/\{maxpengingat\}/g, String(reminder.maxFollowups ?? maxFollowups ?? 1));
}

export type ReminderPreSendOutcome =
  | { status: 'EXPIRED' }
  | { status: 'SKIPPED'; reason: 'reachout_restricted' };

export function getReminderPreSendOutcome(
  expiresAtMs: number,
  isSuppressed: boolean,
  now: number,
): ReminderPreSendOutcome | undefined {
  if (now > expiresAtMs) return { status: 'EXPIRED' };
  if (isSuppressed) return { status: 'SKIPPED', reason: 'reachout_restricted' };
  return undefined;
}

async function processHealthReportJob(
  job: Job<ReminderJobPayload>,
  payload: Extract<ReminderJobPayload, { kind: 'health_report' }>,
  token?: string,
): Promise<void> {
  if (Date.now() > payload.expiresAtMs) {
    logger.warn({ jobId: job.id, slotKey: payload.slotKey }, '[Queue] Health report expired (SLA), skipping send');
    return;
  }
  const senderBot = payload.botId
    ? await db.getWhatsappBotById(payload.botId).catch(() => null)
    : null;
  if (senderBot && senderBot.status !== 'active') {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, `WhatsApp not ready (${senderBot.status})`);
  }
  const botReady = payload.botId ? wa.isBotReady(payload.botId) : wa.getIsReady();
  if (!botReady) {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, 'WhatsApp not ready');
  }
  const admins = await db.getAllAdmins();
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  for (const admin of admins) {
    if (admin.phone) targets.add(admin.phone);
  }
  if (targets.size === 0) {
    logger.warn({ slotKey: payload.slotKey }, '[Queue] Health report skipped: no admin targets');
    return;
  }
  const text = payload.report.replace('{wa_status}', botReady ? 'connected' : 'disconnected');
  for (const to of targets) {
    await throttleSend(to, true);
    await wa.sendMessage(to, text, {
      lane: 'urgent',
      ...(payload.botId ? { botId: payload.botId } : {}),
    });
  }
  logger.info({ slotKey: payload.slotKey, targetCount: targets.size }, '[Queue] Scheduled health report sent');
}

async function processActivationInviteJob(
  job: Job<ReminderJobPayload>,
  payload: Extract<ReminderJobPayload, { kind: 'activation_invite' }>,
  token?: string,
): Promise<void> {
  if (Date.now() > payload.expiresAtMs) {
    logger.warn({ jobId: job.id, phone: payload.phone }, '[Queue] Activation invite expired (SLA), skipping send');
    return;
  }
  const senderBotId = payload.botId ?? DEFAULT_BOT_ID;
  const senderBot = await db.getWhatsappBotById(senderBotId).catch(() => null);
  if (payload.botId && !senderBot) {
    logger.warn({ jobId: job.id, phone: payload.phone, botId: senderBotId }, '[Queue] Activation invite skipped: bot not found');
    return;
  }
  if (senderBot && senderBot.status !== 'active') {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, `WhatsApp not ready (${senderBot.status})`);
  }
  const botReady = payload.botId ? wa.isBotReady(senderBotId) : wa.getIsReady();
  if (!botReady) {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, 'WhatsApp not ready');
  }
  const user = await db.getUser(payload.phone);
  const alreadyVerified =
    typeof db.isUserVerifiedForBot === 'function'
      ? await db.isUserVerifiedForBot(payload.phone, senderBotId)
      : user?.contactTrust === 'verified';
  if (!user || !user.isActive || alreadyVerified) {
    logger.info({ phone: payload.phone, botId: senderBotId }, '[Queue] Activation invite skipped: user inactive or already verified');
    return;
  }
  if (await isReachOutBlocked(payload.phone, senderBotId)) {
    logger.warn({ phone: payload.phone, botId: senderBotId }, '[Queue] Activation invite skipped: phone is reachout-blocked (ack 463)');
    return;
  }

  let displayName = 'BPS Reminder Bot';
  let org = 'Badan Pusat Statistik';
  try {
    const ops = await operationalSettings.getAll();
    displayName = ops['trustGate.vcardDisplayName'];
    org = ops['trustGate.vcardOrg'];
  } catch {
    // Use fallback vCard labels.
  }
  if (senderBot?.name && senderBot.id !== DEFAULT_BOT_ID) {
    displayName = senderBot.name;
  }

  const vcard = buildBotVcard({
    displayName,
    org,
    botPhone: senderBot?.phone ?? undefined,
  });
  const greeting = [
    `Halo *${payload.name}*,`,
    '',
    `Anda menerima undangan aktivasi layanan pengingat resmi dari *${displayName}*.`,
    'Simpan kartu kontak di bawah ini lalu balas pesan ini sekali (misalnya *"Aktifkan"* atau *"Halo"*) agar kontak Anda terverifikasi dan pengingat terjadwal mulai aktif.',
  ].join('\n');

  const sendOpts = payload.botId ? { botId: senderBotId } : undefined;
  await throttleSend(payload.phone);
  const sentGreeting = await wa.sendMessage(payload.phone, greeting, sendOpts);
  if (!sentGreeting) {
    throw new Error('WhatsApp send failed');
  }
  await wa.sendMessage(payload.phone, vcard.messageContent, sendOpts);
  logger.info({ phone: payload.phone, botId: senderBotId }, '[Queue] Activation invite + vCard sent');
}

async function processPersonalAutoPauseNoticeJob(
  job: Job<ReminderJobPayload>,
  payload: Extract<ReminderJobPayload, { kind: 'personal_autopause_notice' }>,
  token?: string,
): Promise<void> {
  if (Date.now() > payload.expiresAtMs) {
    logger.warn({ jobId: job.id, reminderId: payload.reminderId }, '[Queue] Personal auto-pause notice expired (SLA), skipping');
    return;
  }
  const senderBot = payload.botId
    ? await db.getWhatsappBotById(payload.botId).catch(() => null)
    : null;
  if (senderBot && senderBot.status !== 'active') {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, `WhatsApp not ready (${senderBot.status})`);
  }
  const botReady = payload.botId ? wa.isBotReady(payload.botId) : wa.getIsReady();
  if (!botReady) {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, 'WhatsApp not ready');
  }
  if (await isReachOutBlocked(payload.phone, payload.botId)) {
    logger.warn({ reminderId: payload.reminderId, botId: payload.botId ?? null }, '[Queue] Personal auto-pause notice skipped: phone reachout-blocked');
    return;
  }
  const text = [
    '⏸️ *Pengingat Pribadi Dijeda Otomatis*',
    '',
    `Pengingat *"${payload.title}"* dijeda otomatis karena tidak ada balasan selama *${payload.streak} kali* berturut-turut.`,
    '',
    'Ketik *#ingatanku* untuk melihat daftar atau *#aktif* untuk mengaktifkannya kembali.',
  ].join('\n');
  await throttleSend(payload.phone, true);
  const sent = await wa.sendMessage(payload.phone, text, {
    lane: 'normal',
    ...(payload.botId ? { botId: payload.botId } : {}),
  });
  if (!sent) {
    throw new Error('WhatsApp send failed');
  }
  logger.info({ reminderId: payload.reminderId, streak: payload.streak }, '[Queue] Personal auto-pause notice sent');
}

async function processReminderJob(
  job: Job<ReminderJobPayload>,
  token?: string,
): Promise<void> {
  const payload = job.data;
  if (payload.kind === 'health_report') {
    await processHealthReportJob(job, payload, token);
    return;
  }
  if (payload.kind === 'activation_invite') {
    await processActivationInviteJob(job, payload, token);
    return;
  }
  if (payload.kind === 'personal_autopause_notice') {
    await processPersonalAutoPauseNoticeJob(job, payload, token);
    return;
  }
  const { deliveryId } = payload;
  // A retry or re-run that finds a final delivery stops without sending. This is a read, not a
  // claim: two jobs for one deliveryId running at once could both pass (BullMQ job IDs prevent that).
  const durableDelivery = deliveryId
    ? await getDeliveryForWorker(deliveryId).catch(() => null)
    : null;
  if (durableDelivery ? durableDelivery.status !== 'QUEUED' : await isDeliveryFinal(deliveryId)) {
    logger.warn({ jobId: job.id, deliveryId }, '[Queue] Delivery already final, skipping send');
    return;
  }

  const bullJobId = job.id != null ? String(job.id) : undefined;
  if (deliveryId && bullJobId) {
    try {
      await db.setReminderDeliveryBullJobId(deliveryId, bullJobId);
    } catch (err) {
      logger.warn({ err, deliveryId }, '[Queue] Reminder delivery bullJobId update failed');
    }
  }

  if (Date.now() > payload.expiresAtMs) {
    logger.warn({ jobId: job.id, kind: payload.kind }, '[Queue] Job expired (SLA), skipping send');
    await recordDeliveryOutcome(deliveryId, { status: 'EXPIRED' });
    return;
  }

  const resolvedSender = resolveJobSender({
    payloadBotId: payload.botId,
    persistedBotId: durableDelivery?.botId,
    hasPersistedRow: Boolean(durableDelivery),
  });
  if (!resolvedSender.ok) {
    logger.error(
      {
        jobId: job.id,
        deliveryId,
        reminderId: payload.reminderId,
        error: resolvedSender.error,
        payloadBotId: payload.botId ?? null,
        deliveryBotId: durableDelivery?.botId ?? null,
      },
      '[Queue] Stopping reminder delivery due to unmatched or conflicting sender identity',
    );
    await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: resolvedSender.error });
    return;
  }
  const senderBotId = resolvedSender.botId;
  let senderBot: { id: string; status: string; phone: string | null } | null = null;
  if (senderBotId && durableDelivery) {
    senderBot = await db.getWhatsappBotById(senderBotId);
    if (!senderBot) {
      logger.error(
        { jobId: job.id, deliveryId, reminderId: payload.reminderId, botId: senderBotId },
        '[Queue] Stopping reminder delivery because assigned sender bot does not exist',
      );
      await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: 'sender_not_found' });
      return;
    }
  }

  // Always recheck fresh DB status + live connection before sending:
  // a disabled or temporarily disconnected bot holds its job with a bounded delay until its original deadline.
  if (senderBot && senderBot.status !== 'active') {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, `WhatsApp not ready (${senderBot.status})`);
  }
  const botReady = senderBotId ? wa.isBotReady(senderBotId) : wa.getIsReady();
  if (!botReady) {
    await deferJobUntilBotAvailable(job, token, payload.expiresAtMs, 'WhatsApp not ready');
  }

  let message: string;
  let reminderTitle: string;
  let sentCount: number;
  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to defaults.
  }

  let reminderDef: ReminderDefinition | null = null;
  if (payload.kind === 'initial') {
    const defs = await db.listReminderDefinitions(false);
    reminderDef = defs.find((d) => d.id === payload.reminderId) ?? null;
    if (!reminderDef) {
      logger.warn({ reminderId: payload.reminderId }, '[Queue] Reminder definition missing');
      await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'reminder_missing' });
      return;
    }
    message = buildInitialMessage(reminderDef, payload.name, payload.maxFollowups);
    reminderTitle = reminderDef.title;
    sentCount = 0;
  } else {
    // undefined = lookup failed (send as before); null = definition deleted.
    const found = await db.getReminderDefinitionById(payload.reminderId).catch(() => undefined);
    reminderDef = found ?? null;
    if (found === null) {
      logger.warn({ reminderId: payload.reminderId }, '[Queue] Reminder definition missing');
      await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'reminder_missing' });
      return;
    }
    message = payload.message;
    reminderTitle = payload.reminderTitle;
    sentCount = payload.prevFollowupCount + 1;
  }

  const effectivePolicy = reminderDef ? resolveEffectiveReminderPolicy(reminderDef, ops) : null;
  const respectMute = effectivePolicy ? effectivePolicy.respectMute : true;

  if (respectMute) {
    const onLeave = await db.getActiveLeaves(payload.phone, payload.date);
    if (onLeave.length > 0) {
      await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'on_leave' });
      return;
    }
  }
  const completion = await db.getReminderCompletion(payload.phone, payload.reminderId, payload.date);
  if (completion) {
    await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'already_completed' });
    return;
  }
  if (await isReachOutBlocked(payload.phone, senderBotId)) {
    logger.warn({ phone: payload.phone, reminderId: payload.reminderId, botId: senderBotId ?? null }, `[Queue] Skipping ${payload.kind} reminder: phone is reachout-blocked (ack 463)`);
    await recordDeliveryOutcome(deliveryId, { status: 'SKIPPED', reason: 'reachout_restricted' });
    return;
  }

  await throttleSend(payload.phone, payload.trusted);
  let terminalOutcomeWritten = false;
  let sent: unknown | null;
  const lane: OutboundPriority =
    payload.priority ?? (payload.kind === 'initial' && payload.adhoc ? 'urgent' : 'normal');
  try {
    sent = await wa.sendMessage(payload.phone, message, {
      lane,
      ...(senderBotId ? { botId: senderBotId } : {}),
      beforeSend: async () => {
        const expired = Date.now() > payload.expiresAtMs;
        const suppressed = expired ? false : await isReachOutBlocked(payload.phone, senderBotId);
        const outcome = getReminderPreSendOutcome(payload.expiresAtMs, suppressed, Date.now());
        if (!outcome) return true;
        await recordDeliveryOutcome(deliveryId, outcome);
        terminalOutcomeWritten = true;
        return false;
      },
    });
  } catch (err) {
    await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: String(err) });
    throw err;
  }
  if (terminalOutcomeWritten) return;
  if (!sent) {
    const err = new Error('WhatsApp send failed');
    await recordDeliveryOutcome(deliveryId, { status: 'FAILED', error: String(err) });
    throw err;
  }

  const waMessageId =
    typeof sent === 'object' && sent !== null && 'key' in sent
      ? ((sent as { key?: { id?: string } }).key?.id ?? null)
      : null;

  const isOneWay = effectivePolicy?.ackMode === 'none';
  if (!isOneWay) {
    try {
      await db.setPendingReminderContext(
        payload.phone,
        payload.reminderId,
        payload.date,
        waMessageId,
        senderBotId,
      );
    } catch (err) {
      logger.warn({ err, reminderId: payload.reminderId }, '[Queue] setPendingReminderContext failed');
    }
  }

  const effectiveMaxFollowups =
    payload.kind === 'initial' && payload.adhoc
      ? 0
      : isOneWay || effectivePolicy?.followupStrategy === 'none'
        ? 0
        : payload.maxFollowups;

  metrics.remindersSent.inc({ kind: `${payload.kind}_${payload.reminderId}` });
  if (payload.kind === 'initial') emitReminderSent(payload.phone, payload.reminderId);
  await recordDeliveryOutcome(deliveryId, {
    status: 'SENT',
    waMessageId,
    followup: {
      phone: payload.phone,
      date: payload.date,
      reminderId: payload.reminderId,
      // A test send shares the real reminder's Follow-up state and keys; 0 leaves that chain alone.
      maxFollowups: effectiveMaxFollowups,
      name: payload.name,
      reminderTitle,
      sentCount,
      ...(senderBotId ? { botId: senderBotId } : {}),
      ...(payload.kind === 'initial' && payload.adhoc ? { adhoc: true } : {}),
    },
  });
}

let workerInstance: Worker<ReminderJobPayload> | null = null;
let queueInstance: Queue<ReminderJobPayload> | null = null;

export function getReminderQueue(): Queue<ReminderJobPayload> {
  if (!queueInstance) {
    queueInstance = new Queue<ReminderJobPayload>(REMINDER_QUEUE_NAME, {
      connection: duplicateRedis(),
      prefix: BULLMQ_PREFIX,
    });
  }
  return queueInstance;
}

async function failureAlertCooldownMs(): Promise<number> {
  try {
    const minutes = await operationalSettings.get('botHealth.failureAlertCooldownMinutes');
    return Math.max(0, minutes * 60_000);
  } catch {
    return env.FAILURE_ALERT_COOLDOWN_MS;
  }
}

async function notifyAdminDeliveryFailure(
  job: Job<ReminderJobPayload> | undefined,
  err: unknown,
): Promise<void> {
  const primaryBotId = (await db.getPrimaryWhatsappBotId().catch(() => null)) ?? DEFAULT_BOT_ID;
  const ready = primaryBotId === DEFAULT_BOT_ID ? wa.getIsReady() : wa.isBotReady(primaryBotId);
  if (!ready) return;
  const acquired = await tryAcquireFailureAlertCooldown(await failureAlertCooldownMs());
  if (!acquired) return;

  const admins = await db.getAllAdmins();
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  for (const admin of admins) {
    if (admin.phone) targets.add(admin.phone);
  }
  if (targets.size === 0) return;

  const message = err instanceof Error ? err.message : String(err);
  const text = [
    '⚠️ *Pengiriman reminder gagal*',
    `Job: ${job?.id ?? '-'}`,
    `Error: ${message}`,
  ].join('\n');
  const sendOpts = primaryBotId !== DEFAULT_BOT_ID ? { botId: primaryBotId } : undefined;
  // Audit C4: admin alerts go through the same per-number throttle as normal
  // outbound traffic so an alert burst cannot look like blasting to WhatsApp.
  for (const to of targets) {
    await throttleSend(to);
    await wa.sendMessage(to, text, sendOpts);
  }
}

/**
 * Audit B5: when BullMQ exhausts retries, jobs already past their SLA window
 * end EXPIRED (never sent late) instead of FAILED.
 */
export async function markDeliveryTerminalOnRetryExhaustion(
  deliveryId: string,
  expiresAtMs: number | undefined,
  message: string,
): Promise<void> {
  const expired = expiresAtMs !== undefined && Date.now() > expiresAtMs;
  await recordDeliveryOutcome(deliveryId, expired ? { status: 'EXPIRED' } : { status: 'FAILED', error: message });
}

export function startReminderWorker(): Worker<ReminderJobPayload> {
  if (workerInstance) return workerInstance;
  workerInstance = new Worker<ReminderJobPayload>(
    REMINDER_QUEUE_NAME,
    async (job, token) => {
      await processReminderJob(job, token);
    },
    {
      connection: duplicateRedis(),
      prefix: BULLMQ_PREFIX,
      concurrency: Math.max(1, env.OUTBOUND_CONCURRENCY),
    },
  );
  workerInstance.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id }, '[Queue] Job failed');
    const deliveryId = job?.data && 'deliveryId' in job.data ? job.data.deliveryId : undefined;
    if (deliveryId) {
      const msg = err instanceof Error ? err.message : String(err);
      void markDeliveryTerminalOnRetryExhaustion(deliveryId, job?.data?.expiresAtMs, msg).catch((e: unknown) => {
        logger.warn({ e, deliveryId }, '[Queue] terminal status update failed');
      });
    }
    void notifyAdminDeliveryFailure(job, err).catch((e: unknown) => {
      logger.warn({ e, jobId: job?.id }, '[Queue] notifyAdminDeliveryFailure failed');
    });
  });
  return workerInstance;
}

export async function closeReminderQueue(): Promise<void> {
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}

export async function pauseReminderWorker(): Promise<void> {
  if (workerInstance) await workerInstance.pause();
}

export async function resumeReminderWorker(): Promise<void> {
  if (workerInstance) await workerInstance.resume();
}

export function reminderSlaMs(): number {
  return env.REMINDER_SLA_MINUTES * 60 * 1000;
}

async function resolveReminderSlaMs(): Promise<number> {
  try {
    const minutes = await operationalSettings.get('schedules.reminderSlaMinutes');
    return minutes * 60 * 1000;
  } catch {
    return reminderSlaMs();
  }
}

/**
 * One scheduled initial per phone/reminder/day: the BullMQ jobId and the dispatch log key
 * (ReminderDelivery lifecycle module). Both must match for the dedup to hold.
 */
export function initialDispatchKey(phone: string, reminderId: string, date: string): string {
  return `initial|${phone.replace(/:/g, '_')}|${reminderId}|${date}`;
}

export async function enqueueInitialReminder(params: {
  phone: string;
  reminderId: string;
  name: string;
  maxFollowups: number;
  date?: string;
  deliveryId?: string;
  botId?: string;
  /** Test send: unique job id so it never collides with the scheduled initial's job. */
  adhoc?: boolean;
  priority?: OutboundPriority;
  trusted?: boolean;
}): Promise<void> {
  const date = params.date ?? getCurrentDate();
  const priority: OutboundPriority = params.priority ?? (params.adhoc ? 'urgent' : 'normal');
  const [slot, slaMs] = await Promise.all([
    allocateWaveSlot({ priority }),
    resolveReminderSlaMs(),
  ]);
  const payload: ReminderJobPayload = {
    kind: 'initial',
    phone: params.phone,
    reminderId: params.reminderId,
    name: params.name,
    maxFollowups: params.maxFollowups,
    date,
    expiresAtMs: computeWaveRelativeExpiresAt(slot.scheduledReleaseAtMs, slaMs),
    deliveryId: params.deliveryId,
    ...(params.botId ? { botId: params.botId } : {}),
    priority: slot.lane,
    waveIndex: slot.waveIndex,
    scheduledReleaseAtMs: slot.scheduledReleaseAtMs,
    ...(params.trusted !== undefined ? { trusted: params.trusted } : {}),
    ...(params.adhoc ? { adhoc: true } : {}),
  };
  const jobId = initialDispatchKey(params.phone, params.reminderId, date);
  await getReminderQueue().add('send', payload, {
    jobId: params.adhoc ? `${jobId}|adhoc_${randomBytes(8).toString('hex')}` : jobId,
    delay: slot.delayMs,
    priority: slot.bullPriority,
  });
}

/**
 * Enqueue a follow-up send job. The ReminderDelivery lifecycle module plans its due time
 * (Fibonacci, see docs/architecture.md § Fibonacci follow-up rationale) and calls this.
 */
export async function enqueueFollowupReminder(params: {
  phone: string;
  reminderId: string;
  date: string;
  idempotencyKey: string;
  message: string;
  maxFollowups: number;
  name: string;
  reminderTitle: string;
  prevFollowupCount: number;
  deliveryId?: string;
  botId?: string;
  priority?: OutboundPriority;
  trusted?: boolean;
}): Promise<void> {
  const [slot, slaMs] = await Promise.all([
    allocateWaveSlot({ priority: params.priority ?? 'normal' }),
    resolveReminderSlaMs(),
  ]);
  const payload: ReminderJobPayload = {
    kind: 'followup',
    phone: params.phone,
    reminderId: params.reminderId,
    date: params.date,
    idempotencyKey: params.idempotencyKey,
    message: params.message,
    expiresAtMs: computeWaveRelativeExpiresAt(slot.scheduledReleaseAtMs, slaMs),
    maxFollowups: params.maxFollowups,
    name: params.name,
    reminderTitle: params.reminderTitle,
    prevFollowupCount: params.prevFollowupCount,
    deliveryId: params.deliveryId,
    ...(params.botId ? { botId: params.botId } : {}),
    priority: slot.lane,
    waveIndex: slot.waveIndex,
    scheduledReleaseAtMs: slot.scheduledReleaseAtMs,
    ...(params.trusted !== undefined ? { trusted: params.trusted } : {}),
  };
  const jobId = params.idempotencyKey.replace(/:/g, '_');
  await getReminderQueue().add('send', payload, {
    jobId,
    delay: slot.delayMs,
    priority: slot.bullPriority,
  });
}

export const HEALTH_REPORT_TTL_MS = 60 * 60 * 1000;

export async function enqueueHealthReport(params: {
  date: string;
  slotKey: string;
  report: string;
  botId?: string;
  expiresAtMs?: number;
}): Promise<void> {
  const botId = params.botId ?? (await resolveDefaultSenderBotId().catch(() => undefined));
  const payload: ReminderJobPayload = {
    kind: 'health_report',
    date: params.date,
    slotKey: params.slotKey,
    report: params.report,
    ...(botId ? { botId } : {}),
    expiresAtMs: params.expiresAtMs ?? Date.now() + HEALTH_REPORT_TTL_MS,
  };
  const jobId = `health_report|${params.slotKey.replace(/:/g, '_')}`;
  await getReminderQueue().add('health_report', payload, {
    jobId,
    priority: PRIORITY_URGENT,
  });
}

export const ACTIVATION_INVITE_TTL_MS = 30 * 60 * 1000;

export async function enqueueActivationInvite(params: {
  phone: string;
  name: string;
  botId?: string;
  expiresAtMs?: number;
}): Promise<void> {
  const botId = params.botId ?? (await resolveDefaultSenderBotId().catch(() => undefined));
  const payload: ReminderJobPayload = {
    kind: 'activation_invite',
    phone: params.phone,
    name: params.name,
    ...(botId ? { botId } : {}),
    expiresAtMs: params.expiresAtMs ?? Date.now() + ACTIVATION_INVITE_TTL_MS,
  };
  const jobId = `activation_invite|${params.phone.replace(/:/g, '_')}|${randomBytes(6).toString('hex')}`;
  await getReminderQueue().add('activation_invite', payload, { jobId });
}

export const PERSONAL_AUTOPAUSE_NOTICE_TTL_MS = 60 * 60 * 1000;

export async function enqueuePersonalAutoPauseNotice(params: {
  phone: string;
  reminderId: string;
  title: string;
  streak: number;
  botId?: string;
  expiresAtMs?: number;
}): Promise<void> {
  const payload: ReminderJobPayload = {
    kind: 'personal_autopause_notice',
    phone: params.phone,
    reminderId: params.reminderId,
    title: params.title,
    streak: params.streak,
    ...(params.botId ? { botId: params.botId } : {}),
    expiresAtMs: params.expiresAtMs ?? Date.now() + PERSONAL_AUTOPAUSE_NOTICE_TTL_MS,
  };
  const jobId = `personal_autopause|${params.reminderId}|${params.streak}|${randomBytes(4).toString('hex')}`;
  await getReminderQueue().add('personal_autopause_notice', payload, { jobId });
}

/** Test seam (audit C2): integration tests drive the processor directly with a stubbed transport. */
export const _test = {
  processReminderJob,
  setBotUnavailableRecheckDelayMs(ms: number) {
    botUnavailableRecheckDelayMs = Math.max(20, ms);
  },
  getWorkerInstance: () => workerInstance,
};
