import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/users/menara-pending-invite-count')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => jsonResponse({ count: await db.countMenaraPendingInviteWeb() }),
        },
        ANY: notFound,
      }),
  },
})
