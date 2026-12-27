import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { loginAdmin } from '@new-reminder/domain/services/admin-session.service'
import { readJsonBody } from '@new-reminder/domain/web/body'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { setSessionCookies } from '#/server/session-cookies'

const credentials = z.object({ email: z.string().min(1), password: z.string().min(1) })

export const Route = createFileRoute('/api/v1/auth/login')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.login],
          handler: async ({ request }) => {
            const body = credentials.safeParse(await readJsonBody(request))
            if (!body.success) throw new HttpError(400, 'email_password_required')
            const session = await loginAdmin(body.data.email, body.data.password)
            if (!session) throw new HttpError(401, 'invalid_credentials')
            setSessionCookies(session.tokens)
            return jsonResponse({ ok: true, email: session.email })
          },
        },
        ANY: notFound,
      }),
  },
})
