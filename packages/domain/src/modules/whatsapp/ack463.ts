import { env } from '../../config/env';
import * as db from '../../db/database';
import { takeNotificationMsgId } from '../../infra/notification-msgid-map';
import { blockReachOut } from '../../infra/reachout-suppression';
import { logWhatsapp as logger } from '../../logger';
import { metrics } from '../../metrics';
import { operationalSettings } from '../../services/operational-settings.service';
import { jidToPhone, postAlert } from './util';

export type Ack463Input = {
  botId: string;
  remoteJid?: string | null;
  msgId?: string | null;
};

/**
 * Isolated WhatsApp error-463 receipt handler:
 * - Restricts outreach ONLY for `(botId, blockedPhone)`.
 * - Atomically consumes `(botId, msgId)` at most once.
 * - Reconciles the matching SENT notification to FAILED and schedules at most one failure webhook.
 */
export async function handleOutboundAck463(input: Ack463Input): Promise<{
  blockedPhone: string;
  reconciledNotificationId: string | null;
  webhookEnqueued: boolean;
}> {
  const { botId, remoteJid, msgId } = input;
  logger.warn(
    { botId, jid: remoteJid ?? null, msgId: msgId ?? null, errorCode: '463' },
    '[WhatsApp] Outbound ack error 463 (account reach-out restriction); suppressing outreach for this bot and recipient',
  );
  metrics.messagesFailed.inc({ stage: 'ack_463' });

  const blockedPhone = jidToPhone(remoteJid ?? '');
  if (blockedPhone) {
    try {
      const ttlMs = await operationalSettings
        .get('antiBan.reachoutBlockTtlHours')
        .then((hours) => hours * 3_600_000)
        .catch(() => env.REACHOUT_BLOCK_TTL_MS);
      await blockReachOut(blockedPhone, ttlMs, botId);
      await postAlert(
        'reachout_restricted',
        `WhatsApp ack 463 on bot ${botId}: outreach suppression is active. Wait for an inbound reply on this bot. Do not restart, logout, or re-pair.`,
      );
    } catch (e: unknown) {
      logger.warn({ e, botId }, '[WhatsApp] blockReachOut failed');
    }
  }

  let reconciledNotificationId: string | null = null;
  let webhookEnqueued = false;

  if (msgId) {
    try {
      const notificationId = await takeNotificationMsgId(msgId, botId);
      if (notificationId) {
        const row = await db.getNotification(notificationId);
        const matchesBot = !row?.botId || row.botId === botId;
        if (row && matchesBot && row.status !== 'FAILED' && row.status !== 'EXPIRED') {
          await db.updateNotification(notificationId, {
            status: 'FAILED',
            lastError: 'wa_ack_463_reachout',
          });
          reconciledNotificationId = notificationId;
          if (row.callbackUrl) {
            const { enqueueNotificationWebhook } = await import('../../queues/notification-queue');
            await enqueueNotificationWebhook({
              notificationId,
              phone: blockedPhone || row.phone,
              status: 'FAILED',
              callbackUrl: row.callbackUrl,
              error: 'reachout_restricted',
            });
            webhookEnqueued = true;
          }
        }
      }
    } catch (e: unknown) {
      logger.warn({ e, botId, msgId }, '[WhatsApp] 463 notification reconcile failed');
    }
  }

  return { blockedPhone, reconciledNotificationId, webhookEnqueued };
}
