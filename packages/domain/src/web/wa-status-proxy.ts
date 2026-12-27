import { env } from '../config/env';
import type { WaQrPayload } from '../modules/whatsapp/qr';

/** Pairing-free session snapshot from this process or the worker `/wa/status`. */
export type WaSessionSnapshot = { state: string; isReady: boolean };

/** Maps upstream HTTP success to the public proxy status without inspecting its body. */
export function waStatusProxyCode(upstreamOk: boolean): 200 | 502 {
  return upstreamOk ? 200 : 502;
}

const fetchFromWorker = (path: string): Promise<Response> =>
  fetch(`${env.WORKER_HEALTH_URL}${path}`, {
    headers: { authorization: `Bearer ${env.HEALTH_TOKEN}` },
    signal: AbortSignal.timeout(3000),
  });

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
    const res = await fetchFromWorker('/wa/status');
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

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** The pairing QR from this process (`all`) or the worker; an unreachable worker reads as "no QR". */
export async function readWaQr(): Promise<WaQrPayload> {
  if (env.REMINDER_ROLE === 'all') {
    const { buildWaQrPayload } = await import('../modules/whatsapp/qr');
    return buildWaQrPayload();
  }
  let body: DeepPartial<WaQrPayload> = {};
  try {
    const res = await fetchFromWorker('/wa/qr');
    body = ((await res.json()) as DeepPartial<WaQrPayload> | null) ?? {};
  } catch {
    // The page keeps polling, so the next read can succeed.
  }
  return {
    connected: body.connected ?? false,
    qr: body.qr ?? null,
    dataUrl: body.dataUrl ?? null,
    generatedAt: body.generatedAt ?? null,
    pairing: {
      enabled: body.pairing?.enabled ?? false,
      phone: body.pairing?.phone ?? null,
      code: body.pairing?.code ?? null,
      generatedAt: body.pairing?.generatedAt ?? null,
    },
  };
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
