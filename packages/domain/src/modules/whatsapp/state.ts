import type { WASocket } from '@whiskeysockets/baileys';
import type { IncomingMessage } from '../../interfaces/whatsapp/incoming-message';

export const MAX_RECONNECT_ATTEMPTS = 8;
export const BASE_RECONNECT_MS = 15000;
/** Long pause after the fast reconnect budget is spent. Not a process exit. */
export const EXHAUSTED_COOLDOWN_MS = 15 * 60 * 1000;
export const EXHAUSTED_COOLDOWN_JITTER_MS = 60 * 1000;
/** One operator alert if QR/pairing is still waiting. Not reset on each QR refresh. */
export const PAIRING_WAIT_ALERT_MS = 5 * 60 * 1000;
export const MAX_PAIRING_CODE_FAILURES = 3;
export const POST_CONNECT_SYNC_DELAY_MS = 25_000;
export const WA_ZOMBIE_EVENT_TIMEOUT_MS = 2 * 60 * 1000;
export const WA_ZOMBIE_WATCHDOG_INTERVAL_MS = 30 * 1000;
export const WA_ACK_ERROR_ACCOUNT_RESTRICTION = '463';

export type WaVersion = [number, number, number];

export const waState = {
  sock: null as WASocket | null,
  isReady: false,
  lastEventAt: null as number | null,
  zombieWatchdog: null as NodeJS.Timeout | null,
  adminPhone: null as string | null,
  /** Epoch ms of the first unrecovered drop of a previously ready session (null while up). */
  disconnectedAt: null as number | null,
  /** Epoch ms the session last became (or was last confirmed) ready. */
  lastReadyAt: null as number | null,
  reconnectAttempts: 0,
  reconnectTimer: null as NodeJS.Timeout | null,
  reconnectBusy: false,
  /** True while the long post-exhaustion timer is the one in `reconnectTimer`. */
  reconnectCooldown: false,
  pairingWaitTimer: null as NodeJS.Timeout | null,
  saveCredsRef: null as (() => Promise<void>) | null,
  phoneVerified: false,
  pendingCredsSave: false,
  lastPairingCode: null as string | null,
  lastPairingPhone: null as string | null,
  lastPairingGeneratedAt: null as string | null,
  pairingRequestGeneration: 0,
  pairingCodeFailures: 0,
  lastQr: null as string | null,
  lastQrGeneratedAt: null as string | null,
  readyCallbacks: new Set<() => Promise<void> | void>(),
  messageCallbacks: new Set<(message: IncomingMessage) => Promise<void> | void>(),
  socketGeneration: 0,
  outboundActive: 0,
  outboundLastRunAt: 0,
  outboundUrgentQueue: [] as Array<() => void>,
  outboundQueue: [] as Array<() => void>,
  lidToJidMap: new Map<string, string>(),
};
