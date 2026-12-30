import { createFileRoute } from '@tanstack/react-router'
import { access, notFound } from '#/server/access'
import { finishSso } from '#/server/accounts-sso'

export const Route = createFileRoute('/api/v1/auth/sso/callback')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.public],
          handler: ({ request }) => finishSso(request),
        },
        ANY: notFound,
      }),
  },
})
