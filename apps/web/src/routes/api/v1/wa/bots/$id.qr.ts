import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { readWhatsappBotQr } from '@new-reminder/domain/services/whatsapp-bot.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

const NO_STORE = { headers: { 'cache-control': 'no-store' } }

const botQrResponse = z.object({
  botId: z.string(),
  connected: z.boolean(),
  qr: z.string().nullable(),
  dataUrl: z.string().nullable(),
  generatedAt: z.string().nullable(),
  pairing: z.object({
    enabled: z.boolean(),
    phone: z.string().nullable(),
    code: z.string().nullable(),
    generatedAt: z.string().nullable(),
  }),
})

export const Route = createFileRoute('/api/v1/wa/bots/$id/qr')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          // QR and pairing codes grant control of the WhatsApp account: admin-only, never cached.
          middleware: [access.adminRead],
          handler: async ({ params }) =>
            jsonResponse(botQrResponse.parse(await readWhatsappBotQr(params.id)), NO_STORE),
        },
        ANY: notFound,
      }),
  },
})
