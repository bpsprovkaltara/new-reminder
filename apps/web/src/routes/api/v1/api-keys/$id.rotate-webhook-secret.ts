import { createFileRoute } from '@tanstack/react-router'
import { rotateWebhookSecret } from '@new-reminder/domain/services/api-key.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/api-keys/$id/rotate-webhook-secret')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) =>
            jsonResponse({ ok: true, ...(await rotateWebhookSecret(params.id, admin.adminId)) }),
        },
        ANY: notFound,
      }),
  },
})
