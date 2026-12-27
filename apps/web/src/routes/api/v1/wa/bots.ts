import { createFileRoute } from '@tanstack/react-router'
import { listWhatsappBotsWithLiveStatus } from '@new-reminder/domain/services/whatsapp-bot.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { whatsappBotListResponse } from '#/server/whatsapp-bot-schemas'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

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
        ANY: notFound,
      }),
  },
})
