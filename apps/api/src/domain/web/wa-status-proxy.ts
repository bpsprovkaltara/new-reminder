import { env } from '../config/env';

/** Pairing-free session snapshot from this process or the worker `/wa/status`. */
export type WaSessionSnapshot = { state: string; isReady: boolean };

/** Maps upstream HTTP success to the public proxy status without inspecting its body. */
export function waStatusProxyCode(upstreamOk: boolean): 200 | 502 {
  return upstreamOk ? 200 : 502;
}

/**
 * In-process snapshot when this role owns WhatsApp (`all`); otherwise the
 * token-protected worker `/wa/status`. Returns null on fetch failure, timeout, or a non-ok upstream.
 */
export async function readWaSessionSnapshot(): Promise<WaSessionSnapshot | null> {
  if (env.REMINDER_ROLE === 'all') {
    const { getWaSessionSnapshot } = await import('../modules/whatsapp/session-status');
    return getWaSessionSnapshot();
  }
  try {
    const res = await fetch(`${env.WORKER_HEALTH_URL}/wa/status`, {
      headers: { authorization: `Bearer ${env.HEALTH_TOKEN}` },
      signal: AbortSignal.timeout(3000),
    });
    if (waStatusProxyCode(res.ok) !== 200) return null;
    const body = (await res.json()) as { state?: unknown; isReady?: unknown };
    return {
      state: typeof body.state === 'string' ? body.state : 'connecting',
      isReady: body.isReady === true,
    };
  } catch {
    return null;
  }
}

/** Dashboard `whatsapp` field: open session, closed session, or worker I/O failure. */
export function dashboardWhatsappStatus(
  snapshot: WaSessionSnapshot | null,
): 'connected' | 'disconnected' | 'unreachable' {
  if (!snapshot) return 'unreachable';
  return snapshot.isReady ? 'connected' : 'disconnected';
}

/** Fields the snapshot and `/health` do not provide; keep the public status shape stable. */
export const dashboardStatusDefaults = {
  reconnectAttempts: 0,
  adminPhone: null as string | null,
  pairing: {
    enabled: false,
    phone: null as string | null,
    code: null as string | null,
    generatedAt: null as string | null,
  },
};
