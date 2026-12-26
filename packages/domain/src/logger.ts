import pino from 'pino';
import { env } from './config/env';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'phone',
      '*.phone',
      '*.userPhone',
      'remoteJid',
      '*.remoteJid',
      'jid',
      '*.jid',
      'message',
      'msg.message',
      'content',
      '*.text',
      '*.caption',
      'body',
      '*.body',
      'pairingCode',
      '*.pairingCode',
      'jobId',
      '*.jobId',
      'pnJid',
      '*.pnJid',
      'from',
      '*.from',
    ],
    censor: '[REDACTED]',
  },
  base: { service: env.SERVICE_NAME },
});

/** Layer tags for log filtering (e.g. `layer=scheduler` in log drains). */
export const logScheduler = logger.child({ layer: 'scheduler' });
export const logQueue = logger.child({ layer: 'queue' });
export const logWhatsapp = logger.child({ layer: 'whatsapp' });
export const logHandler = logger.child({ layer: 'handler' });
