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
export async function waStatusResponse(request?: Request): Promise<Response> {
  const botId = request ? new URL(request.url).searchParams.get('botId')?.trim() || undefined : undefined;
  const {
    getAllBotSessionSnapshots,
    getBotSessionSnapshot,
    getWaSessionSnapshot,
  } = await import('../modules/whatsapp/session-status');
  if (botId) {
    const bot = await getPrisma().whatsappBot.findUnique({ where: { id: botId }, select: { id: true, sessionId: true } });
    if (!bot) throw new HttpError(404, 'bot_not_found');
    const snap = await getBotSessionSnapshot(bot.id, bot.sessionId);
    return jsonResponse(snap, NO_STORE);
  }
  const [primary, bots] = await Promise.all([getWaSessionSnapshot(), getAllBotSessionSnapshots()]);
  return jsonResponse({ ...primary, bots }, NO_STORE);
}

export async function waQrResponse(request?: Request): Promise<Response> {
  const botId = request ? new URL(request.url).searchParams.get('botId')?.trim() || undefined : undefined;
  if (botId) {
    const bot = await getPrisma().whatsappBot.findUnique({ where: { id: botId }, select: { id: true, sessionId: true } });
    if (!bot) throw new HttpError(404, 'bot_not_found');
    const { buildBotQrPayload } = await import('../modules/whatsapp/qr');
    return jsonResponse(await buildBotQrPayload(bot.id, bot.sessionId), NO_STORE);
  }
  const { buildWaQrPayload } = await import('../modules/whatsapp/qr');
  return jsonResponse(await buildWaQrPayload(), NO_STORE);
}

export async function waBotReconnectResponse(botId: string): Promise<Response> {
  const bot = await getPrisma().whatsappBot.findUnique({ where: { id: botId }, select: { id: true, status: true } });
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  const { connectBotSession } = await import('../modules/whatsapp/registry');
  await connectBotSession(bot.id);
  return jsonResponse({ ok: true, botId: bot.id }, NO_STORE);
}

export async function waBotDisconnectResponse(botId: string): Promise<Response> {
  const bot = await getPrisma().whatsappBot.findUnique({ where: { id: botId }, select: { id: true } });
  if (!bot) throw new HttpError(404, 'bot_not_found');
  const { disconnectBotSession } = await import('../modules/whatsapp/registry');
  await disconnectBotSession(bot.id);
  return jsonResponse({ ok: true, botId: bot.id }, NO_STORE);
}
