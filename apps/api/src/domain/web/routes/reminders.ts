import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type { ReminderDefinition } from '../../db/types';
import { getCurrentDate } from '../../config/time';
import { enqueueInitialReminderAdhoc } from '../../queues/reminder-queue';
import { mapReminderOut, normalizeTarget } from '../mappers';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerRemindersRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/reminders', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const defs = await db.listReminderDefinitions(true);
    const out = [];
    for (const d of defs) {
      const pc = d.target === 'custom' ? await db.countReminderParticipants(d.id) : null;
      out.push({
        ...mapReminderOut(d),
        participantCount: d.target === 'custom' ? pc : undefined,
      });
    }
    reply.send({ reminders: out });
  });

  app.get('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const d = await db.getReminderDefinitionById(id);
    if (!d) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const participants = d.target === 'custom' ? await db.listReminderParticipantPhones(id) : [];
    const team = d.target === 'team' && d.team_id ? await db.getTeam(d.team_id) : null;
    reply.send({ reminder: mapReminderOut(d), participants, team });
  });

  app.post('/api/v1/reminders', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as Partial<ReminderDefinition> & { id?: string; team_id?: string | null; teamId?: string | null };
    if (!body?.id || !body.title || !body.time || !body.days || !body.message_template) {
      reply.code(400).send({ error: 'missing_fields' });
      return;
    }
    const target = normalizeTarget(body.target) ?? 'all_active';
    const teamId = (body.team_id ?? body.teamId ?? null) || null;
    if (target === 'team') {
      if (!teamId) {
        reply.code(400).send({ error: 'team_id_required' });
        return;
      }
      const team = await db.getTeam(teamId);
      if (!team) {
        reply.code(400).send({ error: 'unknown_team' });
        return;
      }
    }
    const rem: ReminderDefinition = {
      id: body.id,
      title: body.title,
      time: body.time,
      days: typeof body.days === 'string' ? body.days : JSON.stringify(body.days),
      message_template: body.message_template,
      target,
      team_id: target === 'team' ? teamId : null,
      max_followups: body.max_followups ?? 1,
      is_active: body.is_active !== false,
    };
    await db.upsertReminderDefinition(rem);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_upsert',
      targetType: 'reminder',
      targetId: rem.id,
      metadata: {},
    });
    reply.send({ ok: true, id: rem.id });
  });

  app.patch('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const existing = await db.getReminderDefinitionById(id);
    if (!existing) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const body = req.body as Partial<ReminderDefinition> & { team_id?: string | null; teamId?: string | null };
    const nextTarget = normalizeTarget(body.target) ?? existing.target;
    const nextTeamIdRaw = body.team_id !== undefined ? body.team_id : body.teamId !== undefined ? body.teamId : existing.team_id ?? null;
    const nextTeamId = nextTarget === 'team' ? (nextTeamIdRaw ?? null) : null;
    if (nextTarget === 'team') {
      if (!nextTeamId) {
        reply.code(400).send({ error: 'team_id_required' });
        return;
      }
      const team = await db.getTeam(nextTeamId);
      if (!team) {
        reply.code(400).send({ error: 'unknown_team' });
        return;
      }
    }
    const merged: ReminderDefinition = {
      ...existing,
      title: body.title ?? existing.title,
      time: body.time ?? existing.time,
      days: body.days != null ? (typeof body.days === 'string' ? body.days : JSON.stringify(body.days)) : existing.days,
      message_template: body.message_template ?? existing.message_template,
      target: nextTarget,
      team_id: nextTeamId,
      max_followups: body.max_followups ?? existing.max_followups,
      is_active: body.is_active ?? existing.is_active,
    };
    await db.upsertReminderDefinition(merged);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_patch',
      targetType: 'reminder',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.patch('/api/v1/reminders/:id/active', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { isActive?: boolean };
    if (typeof body?.isActive !== 'boolean') {
      reply.code(400).send({ error: 'isActive_required' });
      return;
    }
    const ok = await db.setReminderDefinitionActive(id, body.isActive);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_active',
      targetType: 'reminder',
      targetId: id,
      metadata: { isActive: body.isActive },
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const existing = await db.getReminderDefinitionById(id);
    if (!existing) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const deliveryCount = await db.countDeliveriesForReminder(id);
    if (deliveryCount > 0) {
      // Soft-delete: reminders with history cannot be hard-deleted (spec MVP).
      const ok = await db.setReminderDefinitionActive(id, false);
      if (!ok) {
        reply.code(404).send({ error: 'not_found' });
        return;
      }
      await db.writeAdminAudit({
        actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
        actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
        action: 'reminder_soft_delete',
        targetType: 'reminder',
        targetId: id,
        metadata: { deliveryCount, mode: 'deactivate' },
      });
      reply.send({ ok: true, softDeleted: true, deliveryCount });
      return;
    }
    const ok = await db.deleteReminderDefinition(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_delete',
      targetType: 'reminder',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true, softDeleted: false });
  });

  app.get('/api/v1/reminders/:id/participants', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    reply.send({ phones: await db.listReminderParticipantPhones(id) });
  });

  app.post('/api/v1/reminders/:id/participants', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!body?.phones?.length) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const adminId = r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null;
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
      await db.addReminderParticipant(id, phone, adminId);
    }
    await db.writeAdminAudit({
      actorAdminId: adminId,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'participants_add',
      targetType: 'reminder',
      targetId: id,
      metadata: { count: body.phones.length },
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/reminders/:id/participants/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id, phone } = req.params as { id: string; phone: string };
    const decodedPhone = decodeURIComponent(phone);
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const ok = await db.removeReminderParticipant(id, decodedPhone);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'participants_remove',
      targetType: 'reminder',
      targetId: id,
      metadata: { phone: decodedPhone },
    });
    reply.send({ ok: true });
  });

  app.post('/api/v1/reminders/:id/test', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phone?: string };
    const targetPhone = body?.phone?.trim();
    if (!targetPhone) {
      reply.code(400).send({ error: 'phone_required' });
      return;
    }
    const def = await db.getReminderDefinitionById(id);
    if (!def) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const u = await db.getUser(targetPhone);
    if (!u) {
      reply.code(400).send({ error: 'unknown_user' });
      return;
    }
    const date = getCurrentDate();
    const row = await db.createReminderDeliveryQueued({
      phone: targetPhone,
      date,
      reminderId: id,
      kind: 'INITIAL',
      followupSeq: null,
      slotTime: 'test',
    });
    await enqueueInitialReminderAdhoc({
      phone: targetPhone,
      reminderId: id,
      name: u.name,
      maxFollowups: def.max_followups ?? u.max_followups ?? 1,
      date,
      deliveryId: row.id,
    });
    reply.send({ ok: true, deliveryId: row.id });
  });
}
