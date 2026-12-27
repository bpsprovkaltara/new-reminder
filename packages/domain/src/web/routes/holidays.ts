import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';
import { holidayResponseSchema } from '../response-schemas';
import { syncNationalHolidays } from '../../services/holiday-sync.service';

// Matches getCurrentDate() in domain/config/time.ts (en-CA locale -> YYYY-MM-DD).
// No minLength/required duplication: `date_and_name_required` already owns
// the missing/empty case in the handler.
const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

const CreateHolidayBody = {
  type: 'object',
  properties: {
    date: { type: 'string', pattern: DATE_PATTERN },
    name: { type: 'string' },
    isNational: { type: 'boolean' },
  },
};

export async function registerHolidaysRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/holidays', { schema: { querystring: { type: 'object', properties: { limit: { type: 'string' }, year: { type: 'string', pattern: '^\\d{4}$' } } }, response: { 200: { type: 'object', properties: { holidays: { type: 'array', items: holidayResponseSchema }, counts: { type: 'object', properties: { national: { type: 'integer' }, manual: { type: 'integer' } }, required: ['national', 'manual'], additionalProperties: false } }, additionalProperties: false } } } }, async (req, reply) => {
        const q = req.query as { limit?: string; year?: string };
        const limit = Math.min(
          100,
          Math.max(1, Number.parseInt(q.limit ?? '30', 10) || 30),
        );
        // year: the whole year, past dates included; otherwise upcoming only.
        const holidays = q.year
          ? await db.listHolidaysInYear(q.year)
          : await db.getUpcomingHolidays(limit);
        const counts = await db.countHolidays();
        reply.send({ holidays, counts });
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/holidays',
        { schema: { body: CreateHolidayBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const body = req.body as {
            date?: string;
            name?: string;
            isNational?: boolean;
          };
          if (!body?.date?.trim() || !body?.name?.trim()) {
            reply.code(400).send({ error: 'date_and_name_required' });
            return;
          }
          await db.addHoliday(
            body.date.trim(),
            body.name.trim(),
            body.isNational === true,
          );
          await db.writeAdminAudit({
            actorAdminId: r.webAuth.adminId,
            action: 'holiday_upsert',
            targetType: 'holiday',
            targetId: body.date.trim(),
            metadata: {
              name: body.name.trim(),
              isNational: body.isNational === true,
            },
          });
          reply.send({ ok: true });
        },
      );

      // Manual "Sync Holidays Now" (Settings → External Sync). Runs regardless of the automatic-sync toggle.
      scope.post('/holidays/sync', async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const result = await syncNationalHolidays();
        await db.writeAdminAudit({
          actorAdminId: r.webAuth.adminId,
          action: 'holiday_sync',
          targetType: 'holiday',
          targetId: null,
          metadata: { ok: result.ok, count: result.count, committed: result.committed },
        });
        reply.send(result);
      });

      scope.delete('/holidays/:date', async (req, reply) => {
        const r = req as WebRequest;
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
    },
    { prefix: '/api/v1' },
  );
}
