import { createFileRoute } from '@tanstack/react-router'
import { liveResponse } from '@new-reminder/domain/web/health'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/livez')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [access.probe], handler: () => liveResponse() },
        ANY: notFound,
      }),
  },
})
