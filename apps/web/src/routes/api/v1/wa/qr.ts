import { createFileRoute } from '@tanstack/react-router'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { readWaQr } from '@new-reminder/domain/web/wa-status-proxy'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/wa/qr')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          // Whoever scans this QR controls the WhatsApp account, so no API key may read it.
          middleware: [access.adminRead],
          handler: async () =>
            jsonResponse(await readWaQr(), { headers: { 'cache-control': 'no-store' } }),
        },
        ANY: notFound,
      }),
  },
})
