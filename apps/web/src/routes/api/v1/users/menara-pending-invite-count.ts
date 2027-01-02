import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { resolveUsersViewBotId } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { queryOf } from '#/server/query'

export const Route = createFileRoute('/api/v1/users/menara-pending-invite-count')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { botId } = queryOf(request)
            const resolvedBotId = await resolveUsersViewBotId(botId)
            return jsonResponse({ count: await db.countMenaraPendingInviteWeb(resolvedBotId) })
          },
        },
        ANY: notFound,
      }),
  },
})
