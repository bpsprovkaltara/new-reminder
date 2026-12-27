import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { syncMenaraNow } from '@new-reminder/domain/services/menara-sync.service'
import { readJsonBody } from '@new-reminder/domain/web/body'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

const snapshotRequest = z.object({ mode: z.literal('snapshot') })

/** The sync button on the users page: only the changes, unless the body asks for everyone. */
export const Route = createFileRoute('/api/v1/menara/sync')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const wantsAll = snapshotRequest.safeParse(await readJsonBody(request)).success
            const summary = await syncMenaraNow(wantsAll ? 'snapshot' : 'incremental', admin.adminId)
            return jsonResponse({ ok: true, summary })
          },
        },
        ANY: notFound,
      }),
  },
})
