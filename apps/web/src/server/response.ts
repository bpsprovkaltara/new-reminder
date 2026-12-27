import { jsonResponse } from '@new-reminder/domain/web/http'
import type { z } from 'zod'

/** JSON with only the fields the schema names, so a new database column never leaks. */
export function filteredJson<TSchema extends z.ZodType>(
  schema: TSchema,
  data: z.input<TSchema>,
): Response {
  return jsonResponse(schema.parse(data))
}
