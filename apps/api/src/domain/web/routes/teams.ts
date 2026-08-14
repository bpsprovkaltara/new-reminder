import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { requireReadHook, requireWriteHook, type WebRequest } from '../auth';
import { mapTeamMemberOut, mapTeamOut } from '../mappers';
import { teamMemberResponseSchema, teamResponseSchema } from '../response-schemas';

// No `required`/id-pattern here: `missing_fields` and `invalid_id` are already
// handler-owned specific codes (the id regex check happens after this schema
// runs) — duplicating either would turn a documented code into `validation_error`.
const CreateTeamBody = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
  },
};

const UpdateTeamBody = {
  type: 'object',
  properties: {
    name: { type: 'string' },
  },
};

// `phones` items validated as strings only when the value is an array; a
// non-array value skips `items` entirely and still hits the handler's own
// `Array.isArray`-based `phones_required` check, unchanged.
const PhonesItemsSchema = {
  type: 'object',
  properties: {
    phones: { items: { type: 'string' } },
  },
};

export async function registerTeamsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/teams', { schema: { response: { 200: { type: 'object', properties: { teams: { type: 'array', items: teamResponseSchema } }, additionalProperties: false } } } }, async (_req, reply) => {
        reply.send({ teams: (await db.listTeams()).map(mapTeamOut) });
      });

      scope.get('/teams/:id', { schema: { response: { 200: { type: 'object', properties: { team: teamResponseSchema, members: { type: 'array', items: teamMemberResponseSchema } }, additionalProperties: false }, 404: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const { id } = req.params as { id: string };
        const team = await db.getTeam(id);
        if (!team) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        const members = await db.listTeamMembers(id);
        reply.send({ team: mapTeamOut(team), members: members.map(mapTeamMemberOut) });
      });

      scope.get('/teams/:id/members', { schema: { response: { 200: { type: 'object', properties: { members: { type: 'array', items: teamMemberResponseSchema } }, additionalProperties: false } } } }, async (req, reply) => {
        const { id } = req.params as { id: string };
        reply.send({ members: (await db.listTeamMembers(id)).map(mapTeamMemberOut) });
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/teams',
        { schema: { body: CreateTeamBody } },
        async (req, reply) => {
          const r = req as WebRequest;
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
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'team_upsert',
            targetType: 'team',
            targetId: id,
            metadata: { name },
          });
          reply.send({ ok: true, team: mapTeamOut(team) });
        },
      );

      scope.patch(
        '/teams/:id',
        { schema: { body: UpdateTeamBody } },
        async (req, reply) => {
          const r = req as WebRequest;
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
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'team_patch',
            targetType: 'team',
            targetId: id,
            metadata: { name },
          });
          reply.send({ ok: true, team: mapTeamOut(team) });
        },
      );

      scope.delete('/teams/:id', async (req, reply) => {
        const r = req as WebRequest;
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

      scope.post(
        '/teams/:id/members',
        { schema: { body: PhonesItemsSchema } },
        async (req, reply) => {
          const r = req as WebRequest;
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
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'team_members_add',
            targetType: 'team',
            targetId: id,
            metadata: { count: body.phones.length, added: result.added },
          });
          reply.send({ ok: true, ...result });
        },
      );

      scope.put(
        '/teams/:id/members',
        { schema: { body: PhonesItemsSchema } },
        async (req, reply) => {
          const r = req as WebRequest;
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
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'team_members_replace',
            targetType: 'team',
            targetId: id,
            metadata: { count: result.count },
          });
          reply.send({ ok: true, ...result });
        },
      );

      scope.delete('/teams/:id/members/:phone', async (req, reply) => {
        const r = req as WebRequest;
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
    },
    { prefix: '/api/v1' },
  );
}
