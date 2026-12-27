import { createFileRoute } from '@tanstack/react-router'
import { readyResponse } from '@new-reminder/domain/web/health'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/readyz')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [access.probe], handler: () => readyResponse() },
        ANY: notFound,
      }),
  },
})
