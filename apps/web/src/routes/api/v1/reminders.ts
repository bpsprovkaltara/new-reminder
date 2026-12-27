import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { listReminders, saveReminder } from '@new-reminder/domain/services/reminder-definition.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody } from '#/server/body'
import { reminderFields } from '#/server/reminder-fields'
import { filteredJson } from '#/server/response'
import { reminder } from '#/server/response-schemas'

const reminderList = z.object({ reminders: z.array(reminder) })

export const Route = createFileRoute('/api/v1/reminders')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => filteredJson(reminderList, { reminders: await listReminders() }),
        },
        POST: {
          middleware: [access.write],
          handler: async ({ request, context: { auth } }) => {
            const body = await parseBody(request, reminderFields)
            return jsonResponse({ ok: true, ...(await saveReminder(body, auth)) })
          },
        },
        ANY: notFound,
      }),
  },
})
