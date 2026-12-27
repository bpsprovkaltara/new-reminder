import { createFileRoute } from '@tanstack/react-router'
import * as db from '@new-reminder/domain/db/database'
import { syncNationalHolidays } from '@new-reminder/domain/services/holiday-sync.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

/** "Sync Holidays Now" in the settings. Runs even when automatic sync is off. */
export const Route = createFileRoute('/api/v1/holidays/sync')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ context: { admin } }) => {
            const result = await syncNationalHolidays()
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'holiday_sync',
              targetType: 'holiday',
              targetId: null,
              metadata: { ok: result.ok, count: result.count, committed: result.committed },
            })
            return jsonResponse(result)
          },
        },
        ANY: notFound,
      }),
  },
})
