export type NotificationStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'EXPIRED';

export type Notification = {
  id: string;
  phone: string;
  message: string;
  topic: string | null;
  status: NotificationStatus;
  lastError: string | null;
  sentAt: string | null;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  callbackStatus: string | null;
  callbackAttempts: number;
  callbackedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
