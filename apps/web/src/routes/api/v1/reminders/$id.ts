import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  deleteReminder,
  getReminder,
  updateReminder,
} from '@new-reminder/domain/services/reminder-definition.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody } from '#/server/body'
import { reminderFields } from '#/server/reminder-fields'
import { filteredJson } from '#/server/response'
import { reminder } from '#/server/response-schemas'

const reminderDetail = z.object({ reminder, participants: z.array(z.string()) })

export const Route = createFileRoute('/api/v1/reminders/$id')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ params }) => filteredJson(reminderDetail, await getReminder(params.id)),
        },
        PATCH: {
          middleware: [access.write],
          handler: async ({ request, params, context: { auth } }) => {
            const body = await parseBody(request, reminderFields)
            await updateReminder(params.id, body, auth)
            return jsonResponse({ ok: true })
          },
        },
        DELETE: {
          middleware: [access.write],
          handler: async ({ params, context: { auth } }) =>
            jsonResponse({ ok: true, ...(await deleteReminder(params.id, auth)) }),
        },
        ANY: notFound,
      }),
  },
})
