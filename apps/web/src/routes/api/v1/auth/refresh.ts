import { createFileRoute } from '@tanstack/react-router'
import { getCookie } from '@tanstack/react-start/server'
import { refreshAdminSession } from '@new-reminder/domain/services/admin-session.service'
import { COOKIE_REFRESH } from '@new-reminder/domain/web/auth'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { clearSessionCookies, setSessionCookies } from '#/server/session-cookies'

export const Route = createFileRoute('/api/v1/auth/refresh')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.public],
          handler: async () => {
            const token = getCookie(COOKIE_REFRESH)
            if (!token) throw new HttpError(401, 'no_refresh')
            const session = await refreshAdminSession(token)
            if (typeof session === 'string') {
              clearSessionCookies()
              throw new HttpError(401, session)
            }
            setSessionCookies(session)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
