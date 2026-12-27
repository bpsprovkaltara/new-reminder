import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { isMenaraSyncConfigured } from '@new-reminder/domain/services/menara-sync.service'
import { SettingValidationError } from '@new-reminder/domain/services/operational-settings.registry'
import {
  operationalSettings,
  toAdminView,
} from '@new-reminder/domain/services/operational-settings.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody } from '#/server/body'
import { filteredJson } from '#/server/response'

const settingsView = z.object({
  settings: z.record(z.string(), z.unknown()),
  /** Never the secret itself: only whether it is set, and a redacted hint. */
  secrets: z.record(z.string(), z.object({ configured: z.boolean(), hint: z.string() })),
  status: z.object({ menaraSyncConfigured: z.boolean() }),
  changedKeys: z.array(z.string()).optional(),
})

const settingsPatch = z.object({ settings: z.record(z.string(), z.unknown()) })

/** Always read through the store, so a GET after another process saved is current. */
const currentView = async () => ({
  ...toAdminView(await operationalSettings.getAll()),
  status: { menaraSyncConfigured: isMenaraSyncConfigured() },
})

export const Route = createFileRoute('/api/v1/settings')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () => filteredJson(settingsView, await currentView()),
        },
        PATCH: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const { settings } = await parseBody(request, settingsPatch)
            try {
              const { changedKeys, changes } = await operationalSettings.update(settings)
              if (changedKeys.length > 0) {
                await db.writeAdminAudit({
                  actorAdminId: admin.adminId,
                  action: 'settings_update',
                  targetType: 'settings',
                  targetId: null,
                  metadata: { changedKeys, changes } as never,
                })
              }
              return filteredJson(settingsView, { ...(await currentView()), changedKeys })
            } catch (error) {
              if (!(error instanceof SettingValidationError)) throw error
              const { key, reason } = error
              const body =
                reason === 'unknown_setting'
                  ? { error: 'unknown_setting', key }
                  : { error: 'invalid_setting', key, reason }
              return jsonResponse(body, { status: 400 })
            }
          },
        },
        ANY: notFound,
      }),
  },
})
