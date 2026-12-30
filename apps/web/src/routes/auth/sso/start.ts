import { createFileRoute } from '@tanstack/react-router'
import { access, notFound } from '#/server/access'
import { startSso } from '#/server/accounts-sso'

export const Route = createFileRoute('/auth/sso/start')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.public],
          handler: ({ request }) => startSso(request),
        },
        ANY: notFound,
      }),
  },
})
