import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { triggerWhatsappBotReconnect } from '@new-reminder/domain/services/whatsapp-bot.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

const reconnectResponse = z.object({
  ok: z.literal(true),
  botId: z.string(),
})

export const Route = createFileRoute('/api/v1/wa/bots/$id/reconnect')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) =>
            jsonResponse(
              reconnectResponse.parse(
                await triggerWhatsappBotReconnect(params.id, admin.adminId),
              ),
              NO_STORE,
            ),
        },
        ANY: notFound,
      }),
  },
})
