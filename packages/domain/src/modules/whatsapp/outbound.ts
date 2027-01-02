import type { AnyMessageContent, WAMessage } from '@whiskeysockets/baileys';
import { env } from '../../config/env';
import type { OutboundPriority } from '../../infra/wave-pool';
import { logWhatsapp as logger } from '../../logger';
import { metrics } from '../../metrics';
import { operationalSettings } from '../../services/operational-settings.service';
import { classifySendFailure, extractSendFailureStatusCode, isRetryableSendFailure } from './send-failure';
import { getBotSocket, isMultiBotDoubleActive, sendViaMultiBotDouble } from './registry';
import { waState } from './state';
import { outboundJitterMs, phoneToJid, sleep } from './util';

export function reserveOutboundSlot(now: number, nextSendAt: number, delayMs: number): number {
  return Math.max(now, nextSendAt) + Math.max(0, delayMs);
}

/**
 * Computes global inter-message spacing for the WhatsApp outbound gate.
 * - `urgent`: fast interactive lane (`OUTBOUND_MIN_DELAY_MS + jitter`).
 * - `normal`: randomized human-like spacing within `[globalMinDelayMs, globalMaxDelayMs]` (default 4–8s).
 */
export function computeGlobalOutboundDelayMs(params: {
  lane: OutboundPriority;
  globalMinDelayMs: number;
  globalMaxDelayMs: number;
  random?: () => number;
}): number {
  if (params.lane === 'urgent') {
    return Math.max(0, env.OUTBOUND_MIN_DELAY_MS) + outboundJitterMs();
  }
  const min = Math.max(0, params.globalMinDelayMs);
  const max = Math.max(min, params.globalMaxDelayMs);
  if (max === min) return min;
  const rand = Math.min(0.999999, Math.max(0, (params.random ?? Math.random)()));
  return min + Math.floor(rand * (max - min + 1));
}

async function resolveGlobalDelayMs(lane: OutboundPriority): Promise<number> {
  if (lane === 'urgent') {
    return computeGlobalOutboundDelayMs({ lane: 'urgent', globalMinDelayMs: 0, globalMaxDelayMs: 0 });
  }
  let globalMinDelayMs = 4_000;
  let globalMaxDelayMs = 8_000;
  try {
    const ops = await operationalSettings.getAll();
    globalMinDelayMs = ops['antiBan.globalMinDelayMs'];
    globalMaxDelayMs = ops['antiBan.globalMaxDelayMs'];
  } catch {
    // Fall back to safe 4–8s defaults if settings store is unreachable.
  }
  return computeGlobalOutboundDelayMs({ lane: 'normal', globalMinDelayMs, globalMaxDelayMs });
}

function totalOutboundDepth(): number {
  return waState.outboundUrgentQueue.length + waState.outboundQueue.length;
}

export function runOutboundQueue(): void {
  while (waState.outboundActive < Math.max(1, env.OUTBOUND_CONCURRENCY) && totalOutboundDepth() > 0) {
    // Always drain urgent interactive / fast-lane tasks ahead of normal wave traffic.
    const next = waState.outboundUrgentQueue.shift() ?? waState.outboundQueue.shift();
    if (!next) break;
    waState.outboundActive += 1;
    metrics.outboundQueueDepth.set(totalOutboundDepth());
    next();
  }
}

export type EnqueueOutboundOptions = {
  lane?: OutboundPriority;
  /** Explicit delay override for deterministic tests. */
  delayOverrideMs?: number;
};

export function enqueueOutbound<T>(
  task: () => Promise<T>,
  options: EnqueueOutboundOptions = {},
): Promise<T> {
  const lane: OutboundPriority = options.lane ?? 'urgent';
  return new Promise<T>((resolve, reject) => {
    const targetQueue = lane === 'urgent' ? waState.outboundUrgentQueue : waState.outboundQueue;
    targetQueue.push(() => {
      const execute = async () => {
        const delayMs = options.delayOverrideMs !== undefined
          ? Math.max(0, options.delayOverrideMs)
          : await resolveGlobalDelayMs(lane);
        const now = Date.now();
        const reservedSendAt = reserveOutboundSlot(now, waState.outboundLastRunAt, delayMs);
        waState.outboundLastRunAt = reservedSendAt;
        const gapMs = Math.max(0, reservedSendAt - now);
        if (gapMs > 0) {
          await sleep(gapMs);
        }
        return task();
      };
      execute()
        .then(resolve)
        .catch(reject)
        .finally(() => {
          waState.outboundActive = Math.max(0, waState.outboundActive - 1);
          metrics.outboundQueueDepth.set(totalOutboundDepth());
          runOutboundQueue();
        });
    });
    metrics.outboundQueueDepth.set(totalOutboundDepth());
    runOutboundQueue();
  });
}

/**
 * Test seam (audit C2): queue integration tests stub the WhatsApp transport
 * through here instead of connecting a real Baileys session.
 */
export type SendOptions = {
  quoted?: WAMessage;
  beforeSend?: () => Promise<boolean>;
  lane?: OutboundPriority;
  botId?: string;
};

type SendOverride = (
  phone: string,
  content: string | AnyMessageContent,
  options: SendOptions,
) => Promise<unknown | null>;

let sendOverride: SendOverride | null = null;

export function setSendMessageOverride(fn: SendOverride | null): void {
  sendOverride = fn;
}

async function isSpecifiedBotAllowedToSend(botId: string): Promise<boolean> {
  const [{ getWhatsappBotById }, { canBotSend }] = await Promise.all([
    import('../../repositories/whatsapp-bot.repository'),
    import('../../services/whatsapp-bot.service'),
  ]);
  const bot = await getWhatsappBotById(botId);
  if (!bot || !canBotSend(bot)) {
    logger.warn(
      { botId, status: bot?.status ?? 'missing' },
      '[WhatsApp] Refusing outbound send for ineligible bot',
    );
    return false;
  }
  return true;
}

export async function sendMessage(
  phone: string,
  content: string | AnyMessageContent,
  options: SendOptions = {},
): Promise<unknown | null> {
  if (options.botId && !(await isSpecifiedBotAllowedToSend(options.botId))) {
    return null;
  }
  if (sendOverride) return sendOverride(phone, content, options);
  if (isMultiBotDoubleActive()) {
    const targetBotId = options.botId ?? 'bot_default';
    const fastTestDelay = env.OUTBOUND_MIN_DELAY_MS === 0 && env.OUTBOUND_JITTER_MS === 0 ? 0 : undefined;
    return enqueueOutbound(
      async () => {
        if (options.beforeSend && !(await options.beforeSend())) return null;
        return sendViaMultiBotDouble(targetBotId, phone, content);
      },
      {
        lane: options.lane ?? 'urgent',
        ...(fastTestDelay !== undefined ? { delayOverrideMs: fastTestDelay } : {}),
      },
    );
  }
  return enqueueOutbound(async () => {
    const target = options.botId ? getBotSocket(options.botId) : { sock: waState.sock, isReady: waState.isReady };
    if (!target?.sock || !target.isReady) return null;
    if (options.beforeSend && !(await options.beforeSend())) return null;
    const jid = phoneToJid(phone);
    const max = env.SEND_MESSAGE_MAX_RETRIES;
    const base = env.SEND_MESSAGE_RETRY_BASE_MS;
    const payload: AnyMessageContent = typeof content === 'string'
      ? { text: content }
      : content;
    let lastError: unknown;

    for (let attempt = 1; attempt <= max; attempt += 1) {
      try {
        return await target.sock.sendMessage(jid, payload, options);
      } catch (error) {
        lastError = error;
        // Ack-based 463 restriction is handled asynchronously in session.ts
        // (messages.update); this classifies the synchronous throw from
        // sock.sendMessage itself, which is a separate signal.
        const statusCode = extractSendFailureStatusCode(error);
        const failureClass = classifySendFailure(statusCode);
        if (!isRetryableSendFailure(failureClass)) {
          logger.error(
            { jid, statusCode, failureClass },
            '[WhatsApp] sendMessage failed with a non-retryable error; stopping early',
          );
          metrics.messagesFailed.inc({ stage: `send_${failureClass}` });
          return null;
        }
        if (attempt < max) {
          metrics.sendRetries.inc({ stage: 'send' });
          await sleep(base * attempt);
        }
      }
    }

    logger.error({ jid, error: lastError }, '[WhatsApp] sendMessage exhausted retries');
    metrics.messagesFailed.inc({ stage: 'send' });
    return null;
  }, { lane: options.lane ?? 'urgent' });
}
