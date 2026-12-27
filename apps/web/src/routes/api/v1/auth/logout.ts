import { createFileRoute } from '@tanstack/react-router'
import { getCookie } from '@tanstack/react-start/server'
import { logoutAdmin } from '@new-reminder/domain/services/admin-session.service'
import { COOKIE_REFRESH } from '@new-reminder/domain/web/auth'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { clearSessionCookies } from '#/server/session-cookies'

export const Route = createFileRoute('/api/v1/auth/logout')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.public],
          handler: async () => {
            const token = getCookie(COOKIE_REFRESH)
            if (token) await logoutAdmin(token)
            clearSessionCookies()
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
