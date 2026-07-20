import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerHolidaysRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/holidays', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as { limit?: string };
    const limit = Math.min(100, Math.max(1, Number.parseInt(q.limit ?? '30', 10) || 30));
    const holidays = await db.getUpcomingHolidays(limit);
    const counts = await db.countHolidays();
    reply.send({ holidays, counts });
  });

  app.post('/api/v1/holidays', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const body = req.body as { date?: string; name?: string; isNational?: boolean };
    if (!body?.date?.trim() || !body?.name?.trim()) {
      reply.code(400).send({ error: 'date_and_name_required' });
      return;
    }
    await db.addHoliday(body.date.trim(), body.name.trim(), body.isNational === true);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth.adminId,
      action: 'holiday_upsert',
      targetType: 'holiday',
      targetId: body.date.trim(),
      metadata: { name: body.name.trim(), isNational: body.isNational === true },
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/holidays/:date', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const { date } = req.params as { date: string };
    const ok = await db.deleteHoliday(date);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth.adminId,
      action: 'holiday_delete',
      targetType: 'holiday',
      targetId: date,
      metadata: {},
    });
    reply.send({ ok: true });
  });
}
