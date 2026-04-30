"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.logHandler = exports.logWhatsapp = exports.logQueue = exports.logScheduler = exports.logger = void 0;
const pino_1 = __importDefault(require("pino"));
const env_1 = require("./config/env");
exports.logger = (0, pino_1.default)({
    level: env_1.env.LOG_LEVEL,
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
        ],
        censor: '[REDACTED]',
    },
    base: { service: env_1.env.SERVICE_NAME },
});
/** Layer tags for log filtering (e.g. `layer=scheduler` in log drains). */
exports.logScheduler = exports.logger.child({ layer: 'scheduler' });
exports.logQueue = exports.logger.child({ layer: 'queue' });
exports.logWhatsapp = exports.logger.child({ layer: 'whatsapp' });
exports.logHandler = exports.logger.child({ layer: 'handler' });
