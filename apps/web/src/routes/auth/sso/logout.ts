import { createFileRoute } from '@tanstack/react-router'
import { access, notFound } from '#/server/access'
import { logoutSso } from '#/server/accounts-sso'

export const Route = createFileRoute('/auth/sso/logout')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.public],
          handler: ({ request }) => logoutSso(request),
        },
        ANY: notFound,
      }),
  },
})
