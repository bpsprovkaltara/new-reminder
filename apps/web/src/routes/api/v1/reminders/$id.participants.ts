import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { addParticipants, listParticipants } from '@new-reminder/domain/services/reminder-definition.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'
import { filteredJson } from '#/server/response'

const participantList = z.object({ phones: z.array(z.string()) })

/** Anything but a list counts as no phones, which the domain answers with `phones_required`. */
const newParticipants = z.object({
  phones: z.preprocess((value) => (Array.isArray(value) ? value : []), z.array(text)),
})

export const Route = createFileRoute('/api/v1/reminders/$id/participants')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ params }) =>
            filteredJson(participantList, { phones: await listParticipants(params.id) }),
        },
        POST: {
          middleware: [access.write],
          handler: async ({ request, params, context: { auth } }) => {
            const { phones } = await parseBody(request, newParticipants)
            await addParticipants(params.id, phones, auth)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
