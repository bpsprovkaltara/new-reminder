import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  getWhatsappBotWithLiveStatus,
  renameWhatsappBot,
} from '@new-reminder/domain/services/whatsapp-bot.service'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'
import { whatsappBotDetailResponse } from '#/server/whatsapp-bot-schemas'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

const renameBotBody = z.object({
  name: text.transform((value) => value.trim()).pipe(z.string().min(1).max(80)),
})

export const Route = createFileRoute('/api/v1/wa/bots/$id')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async ({ params }) => {
            const bot = await getWhatsappBotWithLiveStatus(params.id)
            if (!bot) throw new HttpError(404, 'bot_not_found')
            return jsonResponse(whatsappBotDetailResponse.parse({ bot }), NO_STORE)
          },
        },
        PATCH: {
          middleware: [access.adminWrite],
          handler: async ({ request, params, context: { admin } }) => {
            const body = await parseBody(request, renameBotBody)
            const bot = await renameWhatsappBot(params.id, body.name, admin.adminId)
            return jsonResponse(whatsappBotDetailResponse.parse({ bot }), NO_STORE)
          },
        },
        ANY: notFound,
      }),
  },
})
