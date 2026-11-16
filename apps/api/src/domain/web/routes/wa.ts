import type { FastifyInstance } from 'fastify';

import { env } from '../../config/env';
import { requireAuth, type WebRequest } from '../auth';
import { waStatusProxyCode } from '../wa-status-proxy';


export async function registerWaRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/wa/status', async (req, reply) => {
    const r = req as WebRequest;
    await requireAuth(r, reply);
    if (reply.sent) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    reply.header('Cache-Control', 'no-store');
    if (env.REMINDER_ROLE === 'all') {
      const { getWaSessionSnapshot } = await import('../../modules/whatsapp/session-status');
      reply.send(await getWaSessionSnapshot());
      return;
    }
    try {
      const res = await fetch(`${env.WORKER_HEALTH_URL}/wa/status`, {
        headers: { authorization: `Bearer ${env.HEALTH_TOKEN}` },
        signal: AbortSignal.timeout(3000),
      });
      if (waStatusProxyCode(res.ok) !== 200) {
        reply.code(502).send({ error: 'worker_status_unavailable' });
        return;
      }
      reply.send(await res.json());
    } catch {
      reply.code(502).send({ error: 'worker_status_unavailable' });
    }
  });
  app.get('/api/v1/wa/qr', async (req, reply) => {
    const r = req as WebRequest;
    // Admin-only: scanning this QR links a device to the WhatsApp account.
    // Read-scoped API keys must NOT be able to fetch it (account-takeover vector).
    await requireAuth(r, reply);
    if (reply.sent) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    reply.header('Cache-Control', 'no-store');
    if (env.REMINDER_ROLE === 'all') {
      // Same process owns the WhatsApp session; no worker to proxy to.
      const { buildWaQrPayload } = await import('../../modules/whatsapp/qr');
      reply.send(await buildWaQrPayload());
      return;
    }
    try {
      const res = await fetch(`${env.WORKER_HEALTH_URL}/wa/qr`, {
        headers: { authorization: `Bearer ${env.HEALTH_TOKEN}` },
        signal: AbortSignal.timeout(3000),
      });
      const body = (await res.json()) as {
        connected?: boolean;
        qr?: string | null;
        dataUrl?: string | null;
        generatedAt?: string | null;
        pairing?: {
          enabled?: boolean;
          phone?: string | null;
          code?: string | null;
          generatedAt?: string | null;
        };
      };
      reply.send({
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
      });
    } catch {
      reply.send({
        connected: false,
        qr: null,
        dataUrl: null,
        generatedAt: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      });
    }
  });
}
