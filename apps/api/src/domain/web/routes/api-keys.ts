import type { FastifyInstance } from 'fastify';

import { randomBytes, randomUUID } from 'node:crypto';
import * as db from '../../db/database';
import { hashApiKey } from '../../repositories/api-key.repository';
import { parseScopes } from '../auth-helpers';
import { requireAuth, requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerApiKeysRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/api-keys', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    reply.send({ keys: await db.listApiKeysActive() });
  });

  app.post('/api/v1/api-keys', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const adminId = r.webAuth.adminId;
    const body = req.body as { name?: string; scopes?: string[] };
    if (!body?.name) {
      reply.code(400).send({ error: 'name_required' });
      return;
    }
    const raw = `nrk_${randomBytes(24).toString('base64url')}`;
    const prefix = raw.slice(0, 12);
    const id = randomUUID();
    const scopes = body.scopes?.length ? body.scopes : ['read', 'write'];
    await db.createApiKeyRecord({
      id,
      name: body.name,
      keyPrefix: prefix,
      keyHash: hashApiKey(raw),
      scopes,
      createdByAdminId: adminId,
    });
    await db.writeAdminAudit({
      actorAdminId: adminId,
      action: 'api_key_create',
      targetType: 'api_key',
      targetId: id,
      metadata: {},
    });
    reply.send({ id, name: body.name, key: raw, keyPrefix: prefix, scopes });
  });

  app.post('/api/v1/api-keys/:id/revoke', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const adminActor = r.webAuth.adminId;
    const { id } = req.params as { id: string };
    const ok = await db.revokeApiKeyById(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: adminActor,
      action: 'api_key_revoke',
      targetType: 'api_key',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });
}
