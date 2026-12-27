import { createFileRoute } from '@tanstack/react-router'
import { healthResponse } from '@new-reminder/domain/web/health'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/health')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [access.public], handler: () => healthResponse() },
        ANY: notFound,
      }),
  },
})
