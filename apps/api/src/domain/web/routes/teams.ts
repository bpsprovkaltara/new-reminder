import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerTeamsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/teams', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    reply.send({ teams: await db.listTeams() });
  });

  app.get('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const members = await db.listTeamMembers(id);
    reply.send({ team, members });
  });

  app.post('/api/v1/teams', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { id?: string; name?: string };
    const id = body?.id?.trim();
    const name = body?.name?.trim();
    if (!id || !name) {
      reply.code(400).send({ error: 'missing_fields' });
      return;
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      reply.code(400).send({ error: 'invalid_id' });
      return;
    }
    const team = await db.upsertTeam({ id, name });
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_upsert',
      targetType: 'team',
      targetId: id,
      metadata: { name },
    });
    reply.send({ ok: true, team });
  });

  app.patch('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { name?: string };
    const name = body?.name?.trim();
    if (!name) {
      reply.code(400).send({ error: 'name_required' });
      return;
    }
    const team = await db.updateTeamName(id, name);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_patch',
      targetType: 'team',
      targetId: id,
      metadata: { name },
    });
    reply.send({ ok: true, team });
  });

  app.delete('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const ok = await db.deleteTeam(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_delete',
      targetType: 'team',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.get('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    reply.send({ members: await db.listTeamMembers(id) });
  });

  app.post('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!Array.isArray(body?.phones) || body.phones.length === 0) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
    }
    const result = await db.addTeamMembers(id, body.phones);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_add',
      targetType: 'team',
      targetId: id,
      metadata: { count: body.phones.length, added: result.added },
    });
    reply.send({ ok: true, ...result });
  });

  app.put('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!Array.isArray(body?.phones)) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
    }
    const result = await db.replaceTeamMembers(id, body.phones);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_replace',
      targetType: 'team',
      targetId: id,
      metadata: { count: result.count },
    });
    reply.send({ ok: true, ...result });
  });

  app.delete('/api/v1/teams/:id/members/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id, phone } = req.params as { id: string; phone: string };
    const decodedPhone = decodeURIComponent(phone);
    const ok = await db.removeTeamMember(id, decodedPhone);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_remove',
      targetType: 'team',
      targetId: id,
      metadata: { phone: decodedPhone },
    });
    reply.send({ ok: true });
  });
}
