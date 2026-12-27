import { createFileRoute } from '@tanstack/react-router'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { readWaSessionSnapshot } from '@new-reminder/domain/web/wa-status-proxy'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/wa/status')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () => {
            const headers = { 'cache-control': 'no-store' }
            const snapshot = await readWaSessionSnapshot()
            return snapshot
              ? jsonResponse(snapshot, { headers })
              : jsonResponse({ error: 'worker_status_unavailable' }, { status: 502, headers })
          },
        },
        ANY: notFound,
      }),
  },
})
