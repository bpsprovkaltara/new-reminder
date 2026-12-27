import { createFileRoute } from '@tanstack/react-router'
import { metricsResponse } from '@new-reminder/domain/web/health'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/metrics')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [access.healthToken], handler: () => metricsResponse() },
        ANY: notFound,
      }),
  },
})
