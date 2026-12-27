/** The query string by name; the last value wins when a name is repeated. */
export function queryOf(request: Request): Partial<Record<string, string>> {
  return Object.fromEntries(new URL(request.url).searchParams)
}

/** How many rows to return: `fallback` unless the client asks for a number, and never more than `max`. */
export function rowLimit(raw: string | undefined, fallback: number, max: number): number {
  return Math.min(max, Math.max(1, Number.parseInt(raw ?? '', 10) || fallback))
}
