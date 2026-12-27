import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { createApiKey } from '@new-reminder/domain/services/api-key.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { apiKeyFields } from '#/server/api-key-fields'
import { flag, parseBody } from '#/server/body'
import { filteredJson } from '#/server/response'

/** Whether a webhook secret exists, never the secret. */
const apiKeyList = z.object({
  keys: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      keyPrefix: z.string(),
      scopes: z.array(z.string()),
      appCode: z.string().nullable(),
      appLabel: z.string().nullable(),
      defaultCallbackUrl: z.string().nullable(),
      hasWebhookSecret: z.boolean(),
      webhookSecretUpdatedAt: z.string().nullable(),
      botId: z.string().nullable(),
      botName: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
})

export const Route = createFileRoute('/api/v1/api-keys')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () => filteredJson(apiKeyList, { keys: await db.listApiKeysActive() }),
        },
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const body = await parseBody(
              request,
              apiKeyFields.extend({ generateWebhookSecret: flag.optional() }),
            )
            return jsonResponse(await createApiKey(body, admin.adminId))
          },
        },
        ANY: notFound,
      }),
  },
})
