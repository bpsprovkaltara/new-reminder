import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { resolveUsersViewBotId, saveUser } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { mapUserOut } from '@new-reminder/domain/web/mappers'
import { access, notFound } from '#/server/access'
import { parseBody, role, text } from '#/server/body'
import { queryOf, rowLimit } from '#/server/query'
import { filteredJson } from '#/server/response'

const userList = z.object({
  users: z.array(
    z.object({
      phone: z.string(),
      name: z.string(),
      role: z.string(), // free text in the database: one odd row must not fail the whole list
      isActive: z.boolean(),
      contactTrust: z.enum(['cold', 'verified']),
      verifiedAt: z.string().nullable(),
      menaraPegawaiId: z.string().nullable(),
      reminderPagi: z.string(),
      reminderSore: z.string(),
      hariKerja: z.array(z.number()),
      maxFollowups: z.number(),
    }),
  ),
})

const newUser = z.object({ phone: text.optional(), name: text.optional(), role: role.optional() })

export const Route = createFileRoute('/api/v1/users')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { q, trust, take, skip, menara, active, botId } = queryOf(request)
            const resolvedBotId = await resolveUsersViewBotId(botId)
            const users = await db.listUsersSearchWeb(
              q,
              rowLimit(take, 50, 200),
              Math.max(0, Number.parseInt(skip ?? '', 10) || 0),
              trust === 'cold' || trust === 'verified' ? trust : undefined,
              menara === 'linked' ? menara : undefined,
              active === 'true' ? true : undefined,
              resolvedBotId,
            )
            return filteredJson(userList, { users: users.map(mapUserOut) })
          },
        },
        POST: {
          middleware: [access.write],
          handler: async ({ request, context: { auth } }) => {
            const body = await parseBody(request, newUser)
            return jsonResponse({ ok: true, phone: await saveUser(body, auth) })
          },
        },
        ANY: notFound,
      }),
  },
})
