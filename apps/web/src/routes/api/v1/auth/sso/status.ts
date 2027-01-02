import { createFileRoute } from '@tanstack/react-router'
import { env } from '@new-reminder/domain/config/env'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/auth/sso/status')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.public],
          handler: () =>
            jsonResponse(
              { enabled: env.ACCOUNTS_SSO_ENABLED },
              { headers: { 'cache-control': 'no-store' } },
            ),
        },
        ANY: notFound,
      }),
  },
})
