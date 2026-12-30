import {
  SSO_CHANNEL_NAME,
  SSO_STORAGE_KEY,
  parseSsoError,
  sanitizeRequestId,
} from '@new-reminder/shared'
import type { SsoErrorCode } from '@new-reminder/shared'

const ACK_TIMEOUT_MS = 1000
const CLOSE_CHECK_MS = 300

/** Cross-tab SSO handshake messages; never carry tokens or personal data. */
type SsoMessage =
  | { type: 'sso:ack'; requestId: string }
  | { type: 'sso:done'; requestId: string; ok: true; next: string }
  | { type: 'sso:done'; requestId: string; ok: false; error: SsoErrorCode }

/** Ignore `next` from other tabs: each login tab navigates to its own target. */
function parseMessage(raw: unknown) {
  const {
    type,
    requestId: rid,
    ok,
    error,
  } = Object(raw) as Record<string, unknown>
  const requestId = sanitizeRequestId(rid)
  if (!requestId || (type !== 'sso:ack' && type !== 'sso:done')) return null
  return {
    type,
    requestId,
    error: ok === true ? null : (parseSsoError(error) ?? 'sso_denied'),
  }
}

/** Messages may arrive via both BroadcastChannel and localStorage, so receivers must be idempotent. */
function connect(
  onMessage: (message: NonNullable<ReturnType<typeof parseMessage>>) => void,
) {
  const receive = (raw: unknown) => {
    const message = parseMessage(raw)
    if (message) onMessage(message)
  }
  const channel =
    typeof BroadcastChannel === 'undefined'
      ? null
      : new BroadcastChannel(SSO_CHANNEL_NAME)
  if (channel) channel.onmessage = (event) => receive(event.data)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SSO_STORAGE_KEY || !event.newValue) return
    try {
      receive(JSON.parse(event.newValue))
    } catch {
      // Ignore malformed storage values.
    }
  }
  window.addEventListener('storage', onStorage)

  return {
    send(message: SsoMessage) {
      channel?.postMessage(message)
      try {
        window.localStorage.setItem(SSO_STORAGE_KEY, JSON.stringify(message))
        window.localStorage.removeItem(SSO_STORAGE_KEY)
      } catch {
        // Storage may be blocked; browsers that block it support BroadcastChannel.
      }
    },
    close() {
      channel?.close()
      window.removeEventListener('storage', onStorage)
    },
  }
}

/** Open SSO login in a full new tab. Returns null when blocked and falls back to same-tab redirect. */
export function openSsoTab(next: string | null): string | null {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const rid = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const startUrl = (query: Record<string, string>) =>
    `/auth/sso/start?${new URLSearchParams({ ...query, ...(next && { next }) })}`
  if (window.open(startUrl({ mode: 'tab', rid }), '_blank')) return rid
  window.location.assign(startUrl({ mode: 'redirect' }))
  return null
}

/** Login-tab side: success applies to every open login tab; errors only to the tab that started it. */
export function listenForSso(on: {
  isMine: (requestId: string) => boolean
  success: () => void
  error: (error: SsoErrorCode) => void
}): () => void {
  let succeeded = false
  const tabs = connect(({ type, requestId, error }) => {
    // Do not ack errors owned by another tab, so the completing tab shows it itself if needed.
    if (type !== 'sso:done' || (error && !on.isMine(requestId))) return
    tabs.send({ type: 'sso:ack', requestId })
    if (error) on.error(error)
    else if (!succeeded) {
      succeeded = true
      on.success()
    }
  })
  return tabs.close
}

/** Completing-tab side: broadcast result and close only after receiving a matching ack. */
export function reportSsoResult(
  {
    requestId,
    next,
    error,
  }: { requestId: string; next: string; error: SsoErrorCode | null },
  on: { ack: () => void; stillOpen: () => void; noAck: () => void },
): () => void {
  let timer = setTimeout(() => {
    tabs.close()
    on.noAck()
  }, ACK_TIMEOUT_MS)
  const tabs = connect((message) => {
    if (message.type !== 'sso:ack' || message.requestId !== requestId) return
    clearTimeout(timer)
    tabs.close()
    timer = setTimeout(on.stillOpen, CLOSE_CHECK_MS)
    on.ack()
  })
  tabs.send(
    error
      ? { type: 'sso:done', requestId, ok: false, error }
      : { type: 'sso:done', requestId, ok: true, next },
  )
  return () => {
    clearTimeout(timer)
    tabs.close()
  }
}
