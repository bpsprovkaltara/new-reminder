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

const asNumber = (value: unknown) => {
  if (value === null || typeof value === 'boolean') return Number(value)
  return typeof value === 'string' && value !== '' ? Number(value) : value
}

const integer = (min: number, max: number) => z.preprocess(asNumber, z.number().int().min(min).max(max))

/** A whole number in this range; null reads as 0. */
export const wholeNumber = (min: number, max: number) => z.preprocess(only, integer(min, max))
/** Null or empty text means "not set". */
export const nullableWholeNumber = (min: number, max: number) =>
  z.preprocess((value) => (value === '' ? null : value), z.null().or(integer(min, max)))

const asList = (value: unknown) => (isScalar(value) ? [value] : value)
export const nullableTextList = z.preprocess(asList, z.array(text).nullable())
export const nullableWholeNumberList = (min: number, max: number) =>
  z.preprocess(asList, z.array(wholeNumber(min, max)).nullable())

/** `HH:MM`, zero-padded: the scheduler compares it as text. */
export const clockTime = text.pipe(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))

/** Days of the week (0 = Sunday) as the JSON text the database keeps; a client may send that text or a list. */
export const weekdays = z.union([
  text.pipe(z.string().regex(/^\[.*\]$/)),
  z
    .preprocess(asList, z.array(z.unknown()))
    // On its own, null or a boolean is a mistake, not Sunday or Monday.
    .refine((days) => days.length !== 1 || (days[0] !== null && typeof days[0] !== 'boolean'))
    .pipe(z.array(wholeNumber(0, 6)))
    .transform((days) => JSON.stringify(days)),
])

export const role = text.pipe(z.enum(['user', 'admin']))
