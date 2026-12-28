import { env } from '../config/env';
import type { WaQrPayload } from '../modules/whatsapp/qr';

/** Pairing-free session snapshot from this process or the worker `/wa/status`. */
export type WaSessionSnapshot = { state: string; isReady: boolean };

/** Maps upstream HTTP success to the public proxy status without inspecting its body. */
export function waStatusProxyCode(upstreamOk: boolean): 200 | 502 {
  return upstreamOk ? 200 : 502;
}

const fetchFromWorker = (path: string, init?: RequestInit): Promise<Response> =>
  fetch(`${env.WORKER_HEALTH_URL}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.HEALTH_TOKEN}`,
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(3000),
  });

/**
 * Per-bot connection snapshots: in-process in combined (`all`) mode, or proxied
 * through the token-authenticated worker `/wa/status` in split (`web`) mode.
 * Returns `null` when the worker is unreachable.
 */
export async function readBotSnapshotsFromWorker(
  botId?: string,
): Promise<Record<string, WaSessionSnapshot> | null> {
  if (env.REMINDER_ROLE === 'all') {
    const { getAllBotSessionSnapshots, getBotSessionSnapshot } = await import(
      '../modules/whatsapp/session-status'
    );
    if (botId) {
      const one = await getBotSessionSnapshot(botId);
      return { [botId]: { state: one.state, isReady: one.isReady } };
    }
    return getAllBotSessionSnapshots();
  }
  try {
    const qs = botId ? `?botId=${encodeURIComponent(botId)}` : '';
    const res = await fetchFromWorker(`/wa/status${qs}`);
    if (waStatusProxyCode(res.ok) !== 200) return null;
    const body = (await res.json()) as {
      state?: unknown;
      isReady?: unknown;
      bots?: Record<string, { state?: unknown; isReady?: unknown }>;
    };
    if (botId) {
      return {
        [botId]: {
          state: typeof body.state === 'string' ? body.state : 'connecting',
          isReady: body.isReady === true,
        },
      };
    }
    const out: Record<string, WaSessionSnapshot> = {};
    if (body.bots && typeof body.bots === 'object') {
      for (const [id, snap] of Object.entries(body.bots)) {
        out[id] = {
          state: typeof snap?.state === 'string' ? snap.state : 'connecting',
          isReady: snap?.isReady === true,
        };
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Per-bot QR/pairing payload: in-process (`all`) or worker proxy (`web`).
 * Never returns another bot's credentials; an unreachable worker reads as "no QR".
 */
export async function readBotQrFromWorker(botId: string): Promise<WaQrPayload> {
  if (env.REMINDER_ROLE === 'all') {
    const { buildBotQrPayload } = await import('../modules/whatsapp/qr');
    return buildBotQrPayload(botId);
  }
  let body: DeepPartial<WaQrPayload & { botId?: string }> = {};
  try {
    const res = await fetchFromWorker(`/wa/qr?botId=${encodeURIComponent(botId)}`);
    if (res.ok) {
      const parsed = ((await res.json()) as DeepPartial<WaQrPayload & { botId?: string }> | null) ?? {};
      // Guard: if upstream returned a different botId, discard rather than leak credentials.
      if (!parsed.botId || parsed.botId === botId) {
        body = parsed;
      }
    }
  } catch {
    // Unreachable worker -> empty disconnected payload; never return another bot's QR.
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

/** Triggers pairing/reconnection for one bot in the worker (combined or split mode). */
export async function requestBotReconnectOnWorker(botId: string): Promise<boolean> {
  if (env.REMINDER_ROLE === 'all') {
    const { connectBotSession } = await import('../modules/whatsapp/registry');
    await connectBotSession(botId);
    return true;
  }
  try {
    const res = await fetchFromWorker(`/wa/bots/${encodeURIComponent(botId)}/reconnect`, {
      method: 'POST',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Closes one bot's live connection in the worker (combined or split mode). */
export async function requestBotDisconnectOnWorker(botId: string): Promise<boolean> {
  if (env.REMINDER_ROLE === 'all') {
    const { disconnectBotSession } = await import('../modules/whatsapp/registry');
    await disconnectBotSession(botId);
    return true;
  }
  try {
    const res = await fetchFromWorker(`/wa/bots/${encodeURIComponent(botId)}/disconnect`, {
      method: 'POST',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * In-process snapshot when this role owns WhatsApp (`all`); otherwise the
 * token-protected worker `/wa/status`. Follows the configured primary bot when present.
 * Returns null on fetch failure, timeout, or a non-ok upstream.
 */
export async function readWaSessionSnapshot(): Promise<WaSessionSnapshot | null> {
  let primaryBotId: string | null = null;
  try {
    const { getPrimaryWhatsappBotId } = await import('../repositories/whatsapp-bot.repository');
    primaryBotId = await getPrimaryWhatsappBotId();
  } catch {
    primaryBotId = null;
  }

  if (env.REMINDER_ROLE === 'all') {
    if (primaryBotId && primaryBotId !== 'bot_default') {
      const { getBotSessionSnapshot } = await import('../modules/whatsapp/session-status');
      const snap = await getBotSessionSnapshot(primaryBotId);
      return { state: snap.state, isReady: snap.isReady };
    }
    const { getWaSessionSnapshot } = await import('../modules/whatsapp/session-status');
    return getWaSessionSnapshot();
  }
  try {
    const path =
      primaryBotId && primaryBotId !== 'bot_default'
        ? `/wa/status?botId=${encodeURIComponent(primaryBotId)}`
        : '/wa/status';
    const res = await fetchFromWorker(path);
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

/** The pairing QR for the configured primary bot; an unreachable worker reads as "no QR". */
export async function readWaQr(): Promise<WaQrPayload> {
  let primaryBotId: string | null = null;
  try {
    const { getPrimaryWhatsappBotId } = await import('../repositories/whatsapp-bot.repository');
    primaryBotId = await getPrimaryWhatsappBotId();
  } catch {
    primaryBotId = null;
  }
  if (primaryBotId && primaryBotId !== 'bot_default') {
    return readBotQrFromWorker(primaryBotId);
  }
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
