import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { setReminderActive } from '@new-reminder/domain/services/reminder-definition.service'
import { readJsonBody } from '@new-reminder/domain/web/body'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

/** Unlike the other bodies a real boolean only: "false" as text must not switch a reminder on or off. */
const activeSwitch = z.object({ isActive: z.boolean() })

export const Route = createFileRoute('/api/v1/reminders/$id/active')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        PATCH: {
          middleware: [access.write],
          handler: async ({ request, params, context: { auth } }) => {
            const body = activeSwitch.safeParse(await readJsonBody(request))
            if (!body.success) throw new HttpError(400, 'isActive_required')
            await setReminderActive(params.id, body.data.isActive, auth)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
