export function getCookie(name: string): string | undefined {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))
  return m ? decodeURIComponent(m[1]) : undefined
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

let refreshPromise: Promise<boolean> | null = null

async function tryRefresh(): Promise<boolean> {
  if (refreshPromise) return refreshPromise
  refreshPromise = fetch('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    credentials: 'include',
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshPromise = null
    })
  return refreshPromise
}

async function doFetch(path: string, init?: RequestInit): Promise<Response> {
  const csrf = getCookie('web_csrf')
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string>),
  }
  const method = (init?.method ?? 'GET').toUpperCase()
  // Only declare a JSON body when one is actually sent. Setting
  // Content-Type: application/json on an empty-body request makes Fastify
  // reject it with FST_ERR_CTP_EMPTY_JSON_BODY (e.g. bodyless DELETE).
  if (init?.body != null && !('Content-Type' in headers)) {
    headers['Content-Type'] = 'application/json'
  }
  if (csrf && method !== 'GET' && method !== 'HEAD') {
    headers['x-csrf-token'] = csrf
  }
  return fetch(path, { ...init, headers, credentials: 'include' })
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res = await doFetch(path, init)

  if (res.status === 401) {
    const refreshed = await tryRefresh()
    if (refreshed) {
      res = await doFetch(path, init)
    }
  }

  const text = await res.text()
  let body: unknown = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { raw: text }
  }
  if (!res.ok) {
    throw new ApiError(
      `${res.status}: ${JSON.stringify(body)}`,
      res.status,
      body,
    )
  }
  return body as T
}

export function parseDaysJson(days: string | unknown): number[] {
  if (Array.isArray(days))
    return days.map(Number).filter((n) => !Number.isNaN(n))
  if (typeof days !== 'string') return [1, 2, 3, 4, 5]
  try {
    const v = JSON.parse(days) as unknown
    return Array.isArray(v)
      ? v.map(Number).filter((n) => !Number.isNaN(n))
      : [1, 2, 3, 4, 5]
  } catch {
    return [1, 2, 3, 4, 5]
  }
}

/** Weekday 0–6 (Sun–Sat), Asia/Makassar — matches scheduler `getCurrentDay`. */
export function weekdayMakassar(d: Date): number {
  const w = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Makassar',
    weekday: 'short',
  }).format(d)
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  }
  return map[w] ?? 0
}

export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, day] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, day + delta))
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function previewTemplate(
  template: string,
  values: { name: string; title: string; maxFollowups: number },
): string {
  return template
    .replace(/\{name\}/g, values.name)
    .replace(/\{title\}/g, values.title)
    .replace(/\{maxpengingat\}/g, String(values.maxFollowups))
}

export type WaQrData = {
  connected: boolean
  qr: string | null
  dataUrl: string | null
  generatedAt: string | null
  pairing?: {
    enabled: boolean
    phone: string | null
    code: string | null
    generatedAt: string | null
  }
}

export async function fetchWaQr(): Promise<WaQrData> {
  return api<WaQrData>('/api/v1/wa/qr')
}
