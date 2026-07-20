import type { FastifyInstance } from 'fastify';

import type { ReminderDeliveryStatus } from '@prisma/client';
import * as db from '../../db/database';
import { requireRead, type WebRequest } from '../auth';


export async function registerDeliveriesRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/deliveries', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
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
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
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
    reply.send({ items, nextCursor });
  });
}
