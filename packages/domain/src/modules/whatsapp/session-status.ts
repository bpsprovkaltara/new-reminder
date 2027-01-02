import { metrics } from '../../metrics';

export type WaSessionState = 'connecting' | 'qr' | 'pairing' | 'ready' | 'logged_out' | 'exhausted';

/** Priority: exhausted, logged out, ready, pairing, QR, otherwise connecting. */
export function deriveSessionState(input: {
  isReady: boolean;
  hasQr: boolean;
  pairing: boolean;
  loggedOut: boolean;
  exhausted: boolean;
}): WaSessionState {
  if (input.exhausted) return 'exhausted';
  if (input.loggedOut) return 'logged_out';
  if (input.isReady) return 'ready';
  if (input.pairing) return 'pairing';
  if (input.hasQr) return 'qr';
  return 'connecting';
}

/** Minimal operational snapshot; exposes no QR or pairing data. */
export async function getWaSessionSnapshot(): Promise<{ state: WaSessionState; isReady: boolean }> {
  const { waState } = await import('./state');
  const isReady = waState.isReady;
  const state = deriveSessionState({
    isReady,
    hasQr: Boolean(waState.lastQr),
    pairing: Boolean(waState.lastPairingCode),
    loggedOut: false,
    exhausted: waState.reconnectCooldown,
  });
  metrics.waSessionUp.set(isReady ? 1 : 0);
  return { state, isReady };
}

export async function getBotSessionSnapshot(
  botId: string,
  sessionId?: string,
): Promise<{ botId: string; state: WaSessionState; isReady: boolean }> {
  const { getBotRuntimeSnapshot } = await import('./registry');
  const snap = getBotRuntimeSnapshot(botId, sessionId);
  return { botId: snap.botId, state: snap.state, isReady: snap.isReady };
}

export async function getAllBotSessionSnapshots(): Promise<
  Record<string, { state: WaSessionState; isReady: boolean }>
> {
  const { listAllRuntimeSnapshots } = await import('./registry');
  const raw = listAllRuntimeSnapshots();
  const out: Record<string, { state: WaSessionState; isReady: boolean }> = {};
  for (const [id, snap] of Object.entries(raw)) {
    out[id] = { state: snap.state, isReady: snap.isReady };
  }
  return out;
}
