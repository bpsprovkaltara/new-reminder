import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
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
          handler: ({ context: { auth } }) => {
            if (auth.kind === 'apiKey') return filteredJson(me, { kind: 'apiKey', keyId: auth.keyId })
            return filteredJson(me, { kind: 'admin', id: auth.adminId, email: auth.email })
          },
        },
        ANY: notFound,
      }),
  },
})
