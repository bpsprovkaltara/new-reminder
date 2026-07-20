import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type { Role, UserRow } from '../../db/types';
import { parseCsvRows, dedupeByPhone, normalizePhone } from '../../services/user-import.service';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerUsersRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/users', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as { q?: string; take?: string; skip?: string };
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
    const skip = Math.max(0, Number.parseInt(q.skip ?? '0', 10) || 0);
    reply.send({ users: await db.listUsersSearchWeb(q.q, take, skip) });
  });

  app.post('/api/v1/users', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { phone?: string; name?: string; role?: Role };
    if (!body?.phone || !body?.name) {
      reply.code(400).send({ error: 'phone_name_required' });
      return;
    }
    await db.upsertUser(body.phone, body.name, body.role ?? 'user');
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_upsert',
      targetType: 'user',
      targetId: body.phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.patch('/api/v1/users/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { phone } = req.params as { phone: string };
    const body = req.body as Partial<UserRow> & { name?: string; role?: Role };
    const existing = await db.getUser(phone);
    if (!existing) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    if (body.name !== undefined || body.role !== undefined) {
      await db.upsertUser(phone, body.name ?? existing.name, body.role ?? existing.role);
    }
    if (body.reminder_pagi !== undefined) await db.updateUserSetting(phone, 'reminder_pagi', body.reminder_pagi);
    if (body.reminder_sore !== undefined) await db.updateUserSetting(phone, 'reminder_sore', body.reminder_sore);
    if (body.hari_kerja !== undefined) await db.updateUserSetting(phone, 'hari_kerja', body.hari_kerja);
    if (body.max_followups !== undefined) await db.updateUserSetting(phone, 'max_followups', body.max_followups);
    if (body.is_active !== undefined) await db.updateUserSetting(phone, 'is_active', body.is_active);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_patch',
      targetType: 'user',
      targetId: phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/users/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const phone = decodeURIComponent((req.params as { phone: string }).phone);
    const deleted = await db.removeUser(phone);
    if (!deleted) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_delete',
      targetType: 'user',
      targetId: phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.post('/api/v1/users/bulk', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { csv?: string };
    const csv = typeof body?.csv === 'string' ? body.csv : '';
    if (!csv.trim()) {
      reply.code(400).send({ error: 'csv_required' });
      return;
    }
    if (csv.length > 65536) {
      reply.code(413).send({ error: 'csv_too_large' });
      return;
    }
    const { rows, skipped } = parseCsvRows(csv, 'phone,name');
    const deduped = dedupeByPhone(rows);
    const result = await db.bulkUpsertUsers(deduped.map((row) => ({ phone: row.phone, name: row.name })));
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_bulk_upsert',
      targetType: 'user',
      targetId: null,
      metadata: {
        total: rows.length,
        unique: deduped.length,
        inserted: result.inserted,
        updated: result.updated,
        skipped: skipped.length,
        failed: result.errors.length,
      },
    });
    reply.send({
      ok: true,
      summary: {
        total: rows.length,
        unique: deduped.length,
        inserted: result.inserted,
        updated: result.updated,
        skipped: skipped.length,
        failed: result.errors.length,
        skippedRows: skipped,
        errors: result.errors,
      },
    });
  });
}
