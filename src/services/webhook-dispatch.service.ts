import { createHmac } from 'node:crypto';
import { env } from '../config/env';

export type WebhookPayload = {
  notificationId: string;
  status: 'SENT' | 'FAILED';
  phone: string;
  externalId: string | null;
  ref: string | null;
  sentAt: string | null;
  timestamp: string;
};

export type WebhookDispatchResult =
  | { ok: true; statusCode: number }
  | { ok: false; error: string; statusCode?: number };

function signPayload(body: string, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

export async function dispatchWebhook(
  webhookUrl: string,
  webhookSecret: string | null,
  payload: WebhookPayload,
): Promise<WebhookDispatchResult> {
  const secret = webhookSecret || env.WEBHOOK_SECRET;
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'new-reminder-webhook/1.0',
  };
  if (secret) {
    headers['X-Signature'] = signPayload(body, secret);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.WEBHOOK_TIMEOUT_MS);
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) return { ok: true, statusCode: res.status };
    return { ok: false, error: `HTTP ${res.status}`, statusCode: res.status };
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}
