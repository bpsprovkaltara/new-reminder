import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { getCurrentDate } from '../../config/time';
import { requireRead, type WebRequest } from '../auth';


export async function registerAnalyticsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/analytics/completions', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const date = getCurrentDate();
    const [stats, counts] = await Promise.all([
      db.getUserStatsForDate(date),
      db.countDeliveriesByDateStatus(date),
    ]);
    const deliveryCounts: Record<string, number> = {};
    for (const row of counts) {
      deliveryCounts[row.status] = row.count;
    }
    const sent = deliveryCounts.SENT ?? 0;
    const completed = stats.completionSummary.reduce((acc, row) => acc + row.count, 0);
    reply.send({
      date,
      sent,
      completed,
      completionRate: sent > 0 ? completed / sent : null,
      byReminder: stats.completionSummary.map((row) => ({
        reminderId: row.reminderId,
        title: row.title,
        completions: row.count,
      })),
    });
  });
}
