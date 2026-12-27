import { timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';
import { getPrisma } from '../infra/prisma';
import { getRedisConnection } from '../infra/redis';
import { metrics } from '../metrics';
import { HttpError, jsonResponse } from './http';

const NO_STORE = { headers: { 'cache-control': 'no-store' } };

/** Fail-closed: without a configured HEALTH_TOKEN nothing gets in, not even an empty bearer. */
export function assertHealthToken(request: Request): void {
  const header = request.headers.get('authorization') ?? '';
  const provided = Buffer.from(header.startsWith('Bearer ') ? header.slice(7).trim() : '');
  const expected = Buffer.from(env.HEALTH_TOKEN);
  if (expected.length === 0 || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw new HttpError(401, 'unauthorized');
  }
}

async function dependenciesUp(): Promise<boolean> {
  try {
    await getPrisma().$queryRaw`SELECT 1`;
    return (await getRedisConnection().ping()) === 'PONG';
  } catch {
    return false;
  }
}

export function liveResponse(): Response {
  return jsonResponse({ status: 'live', role: env.REMINDER_ROLE });
}

export async function readyResponse(): Promise<Response> {
  const role = env.REMINDER_ROLE;
  return (await dependenciesUp())
    ? jsonResponse({ status: 'ready', role, checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' } })
    : jsonResponse({ status: 'not_ready', role }, { status: 503 });
}

export async function healthResponse(): Promise<Response> {
  const role = env.REMINDER_ROLE;
  return (await dependenciesUp())
    ? jsonResponse({ status: 'healthy', role })
    : jsonResponse({ status: 'unhealthy', role }, { status: 503 });
}

export async function metricsResponse(): Promise<Response> {
  return new Response(await metrics.register.metrics(), { headers: { 'content-type': metrics.register.contentType } });
}

// Dynamic imports keep the web and scheduler roles from loading Baileys at boot.
export async function waStatusResponse(): Promise<Response> {
  const { getWaSessionSnapshot } = await import('../modules/whatsapp/session-status');
  return jsonResponse(await getWaSessionSnapshot(), NO_STORE);
}

export async function waQrResponse(): Promise<Response> {
  const { buildWaQrPayload } = await import('../modules/whatsapp/qr');
  return jsonResponse(await buildWaQrPayload(), NO_STORE);
}
