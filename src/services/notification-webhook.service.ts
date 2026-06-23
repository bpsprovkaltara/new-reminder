import { createHmac } from 'node:crypto';

export type NotificationWebhookPayload = {
  id: string;
  phone: string;
  status: 'SENT' | 'FAILED' | 'EXPIRED';
  event: 'notification.sent' | 'notification.failed' | 'notification.expired';
  sentAt: string | null;
  error: string | null;
  timestamp: string;
};

export function buildNotificationWebhookPayload(params: {
  id: string;
  phone: string;
  status: 'SENT' | 'FAILED' | 'EXPIRED';
  sentAt?: Date | null;
  error?: string | null;
}): NotificationWebhookPayload {
  const event =
    params.status === 'SENT'
      ? 'notification.sent'
      : params.status === 'EXPIRED'
        ? 'notification.expired'
        : 'notification.failed';
  return {
    id: params.id,
    phone: params.phone,
    status: params.status,
    event,
    sentAt: params.sentAt ? params.sentAt.toISOString() : null,
    error: params.error ?? null,
    timestamp: new Date().toISOString(),
  };
}

export function signNotificationWebhookBody(body: string, secret: string): string {
  const digest = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function isValidCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
