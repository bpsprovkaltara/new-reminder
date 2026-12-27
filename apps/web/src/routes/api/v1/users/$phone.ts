import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { deleteUser, updateUser } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { clockTime, flag, parseBody, role, text, weekdays, wholeNumber } from '#/server/body'

const userChanges = z.object({
  phone: text.optional(),
  name: text.optional(),
  role: role.optional(),
  reminderPagi: clockTime.optional(),
  reminderSore: clockTime.optional(),
  hariKerja: weekdays.optional(),
  maxFollowups: wholeNumber(0, 100).optional(),
  isActive: flag.optional(),
})

export const Route = createFileRoute('/api/v1/users/$phone')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        PATCH: {
          middleware: [access.write],
          handler: async ({ request, params, context: { auth } }) => {
            await updateUser(params.phone, await parseBody(request, userChanges), auth)
            return jsonResponse({ ok: true })
          },
        },
        DELETE: {
          middleware: [access.write],
          handler: async ({ params, context: { auth } }) => {
            await deleteUser(params.phone, auth)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
