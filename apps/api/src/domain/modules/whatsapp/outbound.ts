import type { AnyMessageContent, WAMessage } from '@whiskeysockets/baileys';
import { env } from '../../config/env';
import { logWhatsapp as logger } from '../../logger';
import { metrics } from '../../metrics';
import { classifySendFailure, extractSendFailureStatusCode, isRetryableSendFailure } from './send-failure';
import { waState } from './state';
import { outboundJitterMs, phoneToJid, sleep } from './util';

export function reserveOutboundSlot(now: number, nextSendAt: number, delayMs: number): number {
  return Math.max(now, nextSendAt) + Math.max(0, delayMs);
}

export function runOutboundQueue(): void {
  while (waState.outboundActive < Math.max(1, env.OUTBOUND_CONCURRENCY) && waState.outboundQueue.length > 0) {
    const next = waState.outboundQueue.shift();
    if (!next) break;
    waState.outboundActive += 1;
    metrics.outboundQueueDepth.set(waState.outboundQueue.length);
    next();
  }
}

export function enqueueOutbound<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    waState.outboundQueue.push(() => {
      const now = Date.now();
      const delayMs = env.OUTBOUND_MIN_DELAY_MS + outboundJitterMs();
      const reservedSendAt = reserveOutboundSlot(now, waState.outboundLastRunAt, delayMs);
      waState.outboundLastRunAt = reservedSendAt;
      const gapMs = Math.max(0, reservedSendAt - now);
      const run = () => {
        task()
          .then(resolve)
          .catch(reject)
          .finally(() => {
            waState.outboundActive = Math.max(0, waState.outboundActive - 1);
            metrics.outboundQueueDepth.set(waState.outboundQueue.length);
            runOutboundQueue();
          });
      };
      if (gapMs > 0) {
        setTimeout(run, gapMs);
      } else {
        run();
      }
    });
    metrics.outboundQueueDepth.set(waState.outboundQueue.length);
    runOutboundQueue();
  });
}

/**
 * Test seam (audit C2): queue integration tests stub the WhatsApp transport
 * through here instead of connecting a real Baileys session.
 */
type SendOptions = { quoted?: WAMessage; beforeSend?: () => Promise<boolean> };

type SendOverride = (
  phone: string,
  content: string | AnyMessageContent,
  options: SendOptions,
) => Promise<unknown | null>;

let sendOverride: SendOverride | null = null;

export function setSendMessageOverride(fn: SendOverride | null): void {
  sendOverride = fn;
}

export async function sendMessage(
  phone: string,
  content: string | AnyMessageContent,
  options: SendOptions = {},
): Promise<unknown | null> {
  if (sendOverride) return sendOverride(phone, content, options);
  return enqueueOutbound(async () => {
    if (!waState.sock || !waState.isReady) return null;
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
        return await waState.sock.sendMessage(jid, payload, options);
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
  });
}

