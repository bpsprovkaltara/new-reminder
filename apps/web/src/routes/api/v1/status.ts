import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  dashboardStatusDefaults,
  dashboardWhatsappStatus,
  readWaSessionSnapshot,
} from '@new-reminder/domain/web/wa-status-proxy'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const status = z.object({
  whatsapp: z.enum(['connected', 'disconnected', 'unreachable']),
  reconnectAttempts: z.number(),
  adminPhone: z.string().nullable(),
  pairing: z.object({
    enabled: z.boolean(),
    phone: z.string().nullable(),
    code: z.string().nullable(),
    generatedAt: z.string().nullable(),
  }),
})

export const Route = createFileRoute('/api/v1/status')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () =>
            filteredJson(status, {
              whatsapp: dashboardWhatsappStatus(await readWaSessionSnapshot()),
              ...dashboardStatusDefaults,
            }),
        },
        ANY: notFound,
      }),
  },
})
