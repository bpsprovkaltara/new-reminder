"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.metrics = void 0;
const prom_client_1 = require("prom-client");
const register = new prom_client_1.Registry();
const messagesFailed = new prom_client_1.Counter({
    name: 'messages_failed_total',
    help: 'Total failed outgoing WhatsApp messages',
    labelNames: ['stage'],
    registers: [register],
});
const handlerErrors = new prom_client_1.Counter({
    name: 'handler_errors_total',
    help: 'Total handler errors',
    registers: [register],
});
const remindersSent = new prom_client_1.Counter({
    name: 'reminders_sent_total',
    help: 'Total reminders sent',
    labelNames: ['kind'],
    registers: [register],
});
const reconnectAttempts = new prom_client_1.Counter({
    name: 'wa_reconnect_attempts_total',
    help: 'Total WhatsApp reconnect attempts',
    registers: [register],
});
const reconnectFailures = new prom_client_1.Counter({
    name: 'wa_reconnect_failures_total',
    help: 'Total WhatsApp reconnect failures',
    registers: [register],
});
const reconnectSuccess = new prom_client_1.Counter({
    name: 'wa_reconnect_success_total',
    help: 'Total WhatsApp reconnect success events',
    registers: [register],
});
const sendRetries = new prom_client_1.Counter({
    name: 'wa_send_retries_total',
    help: 'Total retries attempted for outgoing messages',
    labelNames: ['stage'],
    registers: [register],
});
const rateLimitDenied = new prom_client_1.Counter({
    name: 'rate_limit_denied_total',
    help: 'Total denied requests due to rate limiting',
    registers: [register],
});
const outboundQueueDepth = new prom_client_1.Gauge({
    name: 'wa_outbound_queue_depth',
    help: 'Current outbound queue depth',
    registers: [register],
});
const schedulerTickDuration = new prom_client_1.Histogram({
    name: 'scheduler_tick_duration_seconds',
    help: 'Duration of scheduler tick in seconds',
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
    registers: [register],
});
const webHttpRequests = new prom_client_1.Counter({
    name: 'web_http_requests_total',
    help: 'HTTP requests handled by REMINDER_ROLE=web',
    labelNames: ['method', 'route', 'status'],
    registers: [register],
});
exports.metrics = {
    register,
    messagesFailed,
    handlerErrors,
    remindersSent,
    reconnectAttempts,
    reconnectFailures,
    reconnectSuccess,
    sendRetries,
    rateLimitDenied,
    outboundQueueDepth,
    schedulerTickDuration,
    webHttpRequests,
};
