import { z } from 'zod'
import { readJsonBody } from '@new-reminder/domain/web/body'
import { HttpError } from '@new-reminder/domain/web/http'

/** The JSON body as the schema describes it; anything else is 400 `validation_error`. */
export async function parseBody<TSchema extends z.ZodType>(
  request: Request,
  schema: TSchema,
): Promise<z.output<TSchema>> {
  const body = schema.safeParse(await readJsonBody(request))
  if (!body.success) throw new HttpError(400, 'validation_error')
  return body.data
}

// Field types that accept what API clients already send: numbers as text, "true" for
// true, one value for a list. test/integration/http-contract-body.test.ts lists the cases.

const isScalar = (value: unknown) => ['string', 'number', 'boolean'].includes(typeof value)
const only = (value: unknown): unknown => (Array.isArray(value) && value.length === 1 ? value[0] : value)

const toText = (value: unknown) => (isScalar(value) ? String(value) : value)

/** Null reads as empty text. */
export const text = z.preprocess((value) => toText(only(value)) ?? '', z.string())
export const nullableText = z.preprocess(toText, z.string().nullable())
export const isoDate = text.pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))

const BOOLEANS = new Map<unknown, boolean>([
  ['true', true],
  [1, true],
  ['false', false],
  [0, false],
  [null, false],
])
export const flag = z.preprocess((value) => BOOLEANS.get(only(value)) ?? only(value), z.boolean())

export const textList = z.preprocess(
  (value) => (value === null || isScalar(value) ? [value] : value),
  z.array(text),
)
