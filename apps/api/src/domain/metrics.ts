import { Counter, Gauge, Histogram, Registry } from 'prom-client';

const register = new Registry();

const messagesFailed = new Counter({
  name: 'messages_failed_total',
  help: 'Total failed outgoing WhatsApp messages',
  labelNames: ['stage'],
  registers: [register],
});

const handlerErrors = new Counter({
  name: 'handler_errors_total',
  help: 'Total handler errors',
  registers: [register],
});

const remindersSent = new Counter({
  name: 'reminders_sent_total',
  help: 'Total reminders sent',
  labelNames: ['kind'],
  registers: [register],
});

const reconnectAttempts = new Counter({
  name: 'wa_reconnect_attempts_total',
  help: 'Total WhatsApp reconnect attempts',
  registers: [register],
});

const reconnectFailures = new Counter({
  name: 'wa_reconnect_failures_total',
  help: 'Total WhatsApp reconnect failures',
  registers: [register],
});

const reconnectSuccess = new Counter({
  name: 'wa_reconnect_success_total',
  help: 'Total WhatsApp reconnect success events',
  registers: [register],
});

const zombieConnections = new Counter({
  name: 'wa_zombie_connections_total',
  help: 'Observed WhatsApp connections that are ready but appear unresponsive',
  labelNames: ['reason'],
  registers: [register],
});

const sendRetries = new Counter({
  name: 'wa_send_retries_total',
  help: 'Total retries attempted for outgoing messages',
  labelNames: ['stage'],
  registers: [register],
});

const rateLimitDenied = new Counter({
  name: 'rate_limit_denied_total',
  help: 'Total denied requests due to rate limiting',
  registers: [register],
});

const outboundQueueDepth = new Gauge({
  name: 'wa_outbound_queue_depth',
  help: 'Current outbound queue depth',
  registers: [register],
});

const waSessionUp = new Gauge({
  name: 'wa_session_up',
  help: 'Whether the WhatsApp session is ready',
  registers: [register],
});

const schedulerTickDuration = new Histogram({
  name: 'scheduler_tick_duration_seconds',
  help: 'Duration of scheduler tick in seconds',
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  registers: [register],
});

const holidaySyncTotal = new Counter({
  name: 'holiday_sync_total',
  help: 'Total holiday sync runs by result',
  labelNames: ['result'],
  registers: [register],
});

const holidaySyncDuration = new Histogram({
  name: 'holiday_sync_duration_seconds',
  help: 'Duration of holiday sync run in seconds',
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30],
  registers: [register],
});

const holidaySyncLastSuccess = new Gauge({
  name: 'holiday_sync_last_success_timestamp',
  help: 'Unix timestamp of last successful holiday sync',
  registers: [register],
});

const holidayCount = new Gauge({
  name: 'holiday_count',
  help: 'Total holidays in DB by source',
  labelNames: ['is_national'],
  registers: [register],
});

const webHttpRequests = new Counter({
  name: 'web_http_requests_total',
  help: 'HTTP requests handled by REMINDER_ROLE=web',
  labelNames: ['method', 'route', 'status'],
  registers: [register],
});

const notificationsSent = new Counter({
  name: 'notifications_sent_total',
  help: 'Total ad-hoc notifications processed by status',
  labelNames: ['status'],
  registers: [register],
});

const notificationWebhook = new Counter({
  name: 'notification_webhook_total',
  help: 'Notification webhook delivery attempts by result',
  labelNames: ['result'],
  registers: [register],
});

const notificationWebhookExhausted = new Counter({
  name: 'notification_webhook_exhausted_total',
  help: 'Notification webhook callbacks exhausted all retry attempts',
  registers: [register],
});

const notificationWebhookLatency = new Histogram({
  name: 'notification_webhook_latency_seconds',
  help: 'Duration of a single notification webhook delivery attempt',
  buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10],
  labelNames: ['result'],
  registers: [register],
});

const blastTotal = new Counter({
  name: 'blast_total',
  help: 'Broadcast (#broadcast) recipients by outcome',
  labelNames: ['result'],
  registers: [register],
});

export const metrics = {
  register,
  messagesFailed,
  handlerErrors,
  remindersSent,
  reconnectAttempts,
  reconnectFailures,
  reconnectSuccess,
  zombieConnections,
  sendRetries,
  rateLimitDenied,
  outboundQueueDepth,
  waSessionUp,
  schedulerTickDuration,
  holidaySyncTotal,
  holidaySyncDuration,
  holidaySyncLastSuccess,
  holidayCount,
  webHttpRequests,
  notificationsSent,
  notificationWebhook,
  notificationWebhookExhausted,
  notificationWebhookLatency,
  blastTotal,
} as const;
