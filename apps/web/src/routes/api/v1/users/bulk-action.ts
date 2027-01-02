import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { BULK_USER_ACTIONS, runBulkUserAction } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text, textList } from '#/server/body'

const bulkAction = z.object({
  action: text.pipe(z.enum(BULK_USER_ACTIONS)),
  phones: textList.refine(
    (phones) =>
      phones.length >= 1 && phones.length <= 100 && phones.every(Boolean) && new Set(phones).size === phones.length,
  ),
  botId: text.optional(),
})

export const Route = createFileRoute('/api/v1/users/bulk-action')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const { action, phones, botId } = await parseBody(request, bulkAction)
            return jsonResponse(await runBulkUserAction(action, phones, admin.adminId, { botId }))
          },
        },
        ANY: notFound,
      }),
  },
})
