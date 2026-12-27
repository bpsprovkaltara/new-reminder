import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { setPrimaryWhatsappBotSelection } from '@new-reminder/domain/services/whatsapp-bot.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'
import { whatsappBotSummary } from '#/server/whatsapp-bot-schemas'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

const setPrimaryBody = z.object({
  botId: text.transform((v) => v.trim()).pipe(z.string().min(1)),
})

const setPrimaryResponse = z.object({
  primaryBotId: z.string(),
  bot: whatsappBotSummary,
})

export const Route = createFileRoute('/api/v1/wa/primary')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        PATCH: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const body = await parseBody(request, setPrimaryBody)
            const result = await setPrimaryWhatsappBotSelection(body.botId, admin.adminId)
            return jsonResponse(setPrimaryResponse.parse(result), NO_STORE)
          },
        },
        ANY: notFound,
      }),
  },
})
