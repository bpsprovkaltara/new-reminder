import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerLeavesRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/leaves', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as { take?: string; phone?: string };
    if (q.phone?.trim()) {
      const leaves = await db.getAllLeaves(q.phone.trim());
      reply.send({ leaves });
      return;
    }
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
    const leaves = await db.listRecentLeaves(take);
    reply.send({ leaves });
  });

  app.post('/api/v1/leaves', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const body = req.body as {
      phone?: string;
      startDate?: string;
      endDate?: string;
      reason?: string;
    };
    if (!body?.phone?.trim() || !body?.startDate?.trim() || !body?.endDate?.trim()) {
      reply.code(400).send({ error: 'phone_start_end_required' });
      return;
    }
    const phone = body.phone.trim();
    const user = await db.getUser(phone);
    if (!user) {
      reply.code(400).send({ error: 'unknown_user' });
      return;
    }
    const overlap = await db.findOverlappingLeave(phone, body.startDate.trim(), body.endDate.trim());
    if (overlap) {
      reply.code(409).send({ error: 'overlap', leave: overlap });
      return;
    }
    const id = await db.addLeaveRequest(
      phone,
      body.startDate.trim(),
      body.endDate.trim(),
      body.reason?.trim() || 'Cuti',
      'approved',
    );
    await db.writeAdminAudit({
      actorAdminId: r.webAuth.adminId,
      action: 'leave_create',
      targetType: 'leave',
      targetId: String(id),
      metadata: { phone, startDate: body.startDate, endDate: body.endDate },
    });
    reply.send({ ok: true, id });
  });

  app.post('/api/v1/leaves/:id/cancel', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const { id } = req.params as { id: string };
    const leaveId = Number.parseInt(id, 10);
    if (!Number.isFinite(leaveId)) {
      reply.code(400).send({ error: 'invalid_id' });
      return;
    }
    const leave = await db.getLeaveById(leaveId);
    if (!leave) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.setLeaveStatus(leaveId, 'cancelled');
    await db.writeAdminAudit({
      actorAdminId: r.webAuth.adminId,
      action: 'leave_cancel',
      targetType: 'leave',
      targetId: String(leaveId),
      metadata: { phone: leave.phone },
    });
    reply.send({ ok: true });
  });
}
