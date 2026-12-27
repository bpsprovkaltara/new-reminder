import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { stopFollowups } from '../../modules/reminder-delivery';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';
import type { LeaveRecord } from '../../db/types';
import { leaveResponseSchema } from '../response-schemas';

const mapLeave = (leave: LeaveRecord): LeaveRecord => leave;

// Matches getCurrentDate() in domain/config/time.ts (en-CA locale -> YYYY-MM-DD).
// No minLength/required duplication: `phone_start_end_required` already owns
// the missing/empty case in the handler.
const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

const CreateLeaveBody = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    startDate: { type: 'string', pattern: DATE_PATTERN },
    endDate: { type: 'string', pattern: DATE_PATTERN },
    reason: { type: 'string' },
  },
};

export async function registerLeavesRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/leaves', { schema: { response: { 200: { type: 'object', properties: { leaves: { type: 'array', items: leaveResponseSchema } }, additionalProperties: false } } } }, async (req, reply) => {
        const q = req.query as { take?: string; phone?: string };
        if (q.phone?.trim()) {
          const leaves = await db.getAllLeaves(q.phone.trim());
          reply.send({ leaves: leaves.map(mapLeave) });
          return;
        }
        const take = Math.min(
          200,
          Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50),
        );
        const leaves = await db.listRecentLeaves(take);
        reply.send({ leaves: leaves.map(mapLeave) });
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/leaves',
        { schema: { body: CreateLeaveBody } },
        async (req, reply) => {
          const r = req as WebRequest;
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
          if (
            !body?.phone?.trim() ||
            !body?.startDate?.trim() ||
            !body?.endDate?.trim()
          ) {
            reply.code(400).send({ error: 'phone_start_end_required' });
            return;
          }
          const phone = body.phone.trim();
          const startDate = body.startDate.trim();
          const endDate = body.endDate.trim();
          if (endDate < startDate) {
            reply.code(400).send({ error: 'invalid_date_range' });
            return;
          }
          const user = await db.getUser(phone);
          if (!user) {
            reply.code(400).send({ error: 'unknown_user' });
            return;
          }
          const overlap = await db.findOverlappingLeave(
            phone,
            startDate,
            endDate,
          );
          if (overlap) {
            reply.code(409).send({ error: 'overlap', leave: overlap });
            return;
          }
          const id = await db.addLeaveRequest(
            phone,
            startDate,
            endDate,
            body.reason?.trim() || 'Cuti',
            'approved',
            'admin',
          );
          await stopFollowups('on_leave', { phone, from: startDate, to: endDate });
          await db.writeAdminAudit({
            actorAdminId: r.webAuth.adminId,
            action: 'leave_create',
            targetType: 'leave',
            targetId: String(id),
            metadata: {
              phone,
              startDate: body.startDate,
              endDate: body.endDate,
            },
          });
          reply.send({ ok: true, id });
        },
      );

      scope.post('/leaves/:id/cancel', async (req, reply) => {
        const r = req as WebRequest;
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
    },
    { prefix: '/api/v1' },
  );
}
