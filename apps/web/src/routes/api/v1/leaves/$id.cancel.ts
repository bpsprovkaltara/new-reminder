import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/leaves/$id/cancel')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) => {
            const id = Number.parseInt(params.id, 10)
            if (!Number.isFinite(id)) throw new HttpError(400, 'invalid_id')
            const leave = await db.getLeaveById(id)
            if (!leave) throw new HttpError(404, 'not_found')
            await db.setLeaveStatus(id, 'cancelled')
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'leave_cancel',
              targetType: 'leave',
              targetId: String(id),
              metadata: { phone: leave.phone },
            })
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
