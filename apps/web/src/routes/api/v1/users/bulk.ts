import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { importUsers } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'

const csvUpload = z.object({ csv: text.optional() })

export const Route = createFileRoute('/api/v1/users/bulk')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.write],
          handler: async ({ request, context: { auth } }) => {
            const { csv = '' } = await parseBody(request, csvUpload)
            return jsonResponse({ ok: true, summary: await importUsers(csv, auth) })
          },
        },
        ANY: notFound,
      }),
  },
})
