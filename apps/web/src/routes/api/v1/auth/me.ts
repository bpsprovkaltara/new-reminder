import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const me = z.object({
  kind: z.enum(['admin', 'apiKey']),
  id: z.string().optional(),
  email: z.string().optional(),
  keyId: z.string().optional(),
})

export const Route = createFileRoute('/api/v1/auth/me')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.signedIn],
          handler: async ({ context: { auth } }) => {
            if (auth.kind === 'apiKey') return filteredJson(me, { kind: 'apiKey', keyId: auth.keyId })
            const admin = await db.findAdminUserById(auth.adminId)
            return filteredJson(me, { kind: 'admin', id: admin?.id, email: admin?.email })
          },
        },
        ANY: notFound,
      }),
  },
})
