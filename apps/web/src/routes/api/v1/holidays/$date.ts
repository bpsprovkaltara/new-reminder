import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/holidays/$date')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        DELETE: {
          middleware: [access.adminWrite],
          handler: async ({ params: { date }, context: { admin } }) => {
            if (!(await db.deleteHoliday(date))) throw new HttpError(404, 'not_found')
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'holiday_delete',
              targetType: 'holiday',
              targetId: date,
              metadata: {},
            })
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
