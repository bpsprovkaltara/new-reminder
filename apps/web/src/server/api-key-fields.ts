import { z } from 'zod'
import { nullableText, text, textList } from '#/server/body'

/** What an admin may set when creating or changing an API key. */
export const apiKeyFields = z.object({
  name: text.optional(),
  scopes: textList.optional(),
  appCode: nullableText.optional(),
  appLabel: nullableText.optional(),
  defaultCallbackUrl: nullableText.optional(),
  botId: text.optional(),
})
