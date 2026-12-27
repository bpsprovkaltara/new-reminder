import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  createWhatsappBotAccount,
  listWhatsappBotsWithLiveStatus,
} from '@new-reminder/domain/services/whatsapp-bot.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'
import {
  whatsappBotDetailResponse,
  whatsappBotListResponse,
} from '#/server/whatsapp-bot-schemas'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

const createBotBody = z.object({
  name: text.transform((value) => value.trim()).pipe(z.string().min(1).max(80)),
})

export const Route = createFileRoute('/api/v1/wa/bots')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () =>
            jsonResponse(
              whatsappBotListResponse.parse(await listWhatsappBotsWithLiveStatus()),
              NO_STORE,
            ),
        },
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const body = await parseBody(request, createBotBody)
            const bot = await createWhatsappBotAccount(body.name, admin.adminId)
            return jsonResponse(whatsappBotDetailResponse.parse({ bot }), {
              status: 201,
              ...NO_STORE,
            })
          },
        },
        ANY: notFound,
      }),
  },
})
