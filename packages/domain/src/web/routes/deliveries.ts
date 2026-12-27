import type { FastifyInstance } from 'fastify';

import type { ReminderDeliveryStatus } from '@prisma/client';
import * as db from '../../db/database';
import { requireReadHook } from '../legacy-auth';
import { mapDeliveryOut } from '../mappers';
import { paginated, deliveryResponseSchema } from '../response-schemas';

export async function registerDeliveriesRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/deliveries', { schema: { response: { 200: paginated(deliveryResponseSchema) } } }, async (req, reply) => {
        const q = req.query as {
          date?: string;
          dateFrom?: string;
          dateTo?: string;
          reminderId?: string;
          phone?: string;
          status?: string;
          take?: string;
          cursor?: string;
        };
        const take = Math.min(
          200,
          Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50),
        );
        const st = q.status as ReminderDeliveryStatus | undefined;
        const { items, nextCursor } = await db.listDeliveriesPaged(
          {
            date: q.date,
            dateFrom: q.dateFrom,
            dateTo: q.dateTo,
            reminderId: q.reminderId,
            phone: q.phone,
            status: st,
          },
          take,
          q.cursor,
        );
        reply.send({ items: items.map(mapDeliveryOut), nextCursor });
      });
    },
    { prefix: '/api/v1' },
  );
}
