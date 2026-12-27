import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { mapAuditLogOut } from '@new-reminder/domain/web/mappers'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const auditLogs = z.object({
  logs: z.array(
    z.object({
      id: z.string(),
      actorAdminId: z.string().nullable(),
      actorApiKeyId: z.string().nullable(),
      action: z.string(),
      targetType: z.string(),
      targetId: z.string().nullable(),
      metadata: z.record(z.string(), z.unknown()),
      createdAt: z.string(),
    }),
  ),
})

export const Route = createFileRoute('/api/v1/audit-logs')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () => {
            const logs = await db.listAdminAuditRecent(100)
            return filteredJson(auditLogs, { logs: logs.map(mapAuditLogOut) })
          },
        },
        ANY: notFound,
      }),
  },
})
