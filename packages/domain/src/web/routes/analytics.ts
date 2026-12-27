import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { getCurrentDate } from '../../config/time';
import { requireReadHook } from '../legacy-auth';

export async function registerAnalyticsRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/analytics/completions', { schema: { response: { 200: { type: 'object', properties: { date: { type: 'string' }, sent: { type: 'integer' }, completed: { type: 'integer' }, completionRate: { type: ['number', 'null'] }, byReminder: { type: 'array', items: { type: 'object', properties: { reminderId: { type: 'string' }, title: { type: 'string' }, completions: { type: 'integer' } }, additionalProperties: false } } }, additionalProperties: false } } } }, async (_req, reply) => {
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
        const completed = stats.completionSummary.reduce(
          (acc, row) => acc + row.count,
          0,
        );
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
    },
    { prefix: '/api/v1' },
  );
}
