import { createFileRoute } from '@tanstack/react-router'
import { waStatusResponse } from '@new-reminder/domain/web/health'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/wa/status')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [access.healthToken], handler: () => waStatusResponse() },
        ANY: notFound,
      }),
  },
})
