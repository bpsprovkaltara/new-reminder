import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { clearReachOut } from '@new-reminder/domain/infra/reachout-suppression'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/ops/reachout-blocks/$phone')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        DELETE: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) => {
            const phone = params.phone.trim()
            if (!phone) throw new HttpError(400, 'phone_required')
            await clearReachOut(phone)
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'reachout_block_clear',
              targetType: 'phone',
              targetId: phone,
              metadata: {},
            })
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
