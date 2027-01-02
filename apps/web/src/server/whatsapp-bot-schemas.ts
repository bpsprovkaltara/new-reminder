import { z } from 'zod'

export const whatsappBotSummary = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  enabled: z.boolean(),
  adminState: z.enum(['pending_pairing', 'active', 'disabled']),
  isPrimary: z.boolean(),
  connectionState: z.enum([
    'connecting',
    'qr',
    'pairing',
    'ready',
    'logged_out',
    'exhausted',
    'disabled',
    'unreachable',
  ]),
  isReady: z.boolean(),
  pairedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const whatsappBotListResponse = z.object({
  primaryBotId: z.string().nullable(),
  bots: z.array(whatsappBotSummary),
})

export const whatsappBotDetailResponse = z.object({
  bot: whatsappBotSummary,
})
