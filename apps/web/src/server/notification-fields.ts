import { z } from 'zod'
import { flag, text } from './body'

/** One notification as an application sends it. The domain names what is missing or wrong. */
export const notificationFields = z.object({
  phone: text.optional(),
  recipient: z
    .object({ menaraPegawaiId: text.optional(), nip: text.optional(), phone: text.optional() })
    .optional(),
  message: text.optional(),
  topic: text.optional(),
  callbackUrl: text.optional(),
  idempotencyKey: text.optional(),
  priority: text.optional(),
  sensitive: flag.optional(),
})
