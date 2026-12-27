import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { sendTestReminder } from '@new-reminder/domain/services/reminder-definition.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'

// In a folder of its own: Vitest would run `$id.test.ts` as a test.

const recipient = z.object({ phone: text.optional() })

export const Route = createFileRoute('/api/v1/reminders/$id/test')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.write],
          handler: async ({ request, params, context: { auth } }) => {
            const { phone } = await parseBody(request, recipient)
            return jsonResponse({ ok: true, deliveryId: await sendTestReminder(params.id, phone, auth) })
          },
        },
        ANY: notFound,
      }),
  },
})
