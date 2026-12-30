import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SSO_CHANNEL_NAME } from '@new-reminder/shared'
import { listenForSso, openSsoTab, reportSsoResult } from './sso-handshake'

const OriginalBroadcastChannel = globalThis.BroadcastChannel
const OriginalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage')
const RID = 'rid-tab-a1'
const cleanups: (() => void)[] = []

let openSpy: ReturnType<typeof vi.fn>
let assignSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  openSpy = vi.fn(() => ({}) as Window)
  assignSpy = vi.fn()
  vi.stubGlobal('open', openSpy)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, assign: assignSpy },
  })
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (key: string, newValue: string) => {
        store.set(key, newValue)
        window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }))
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    },
  })
})

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  globalThis.BroadcastChannel = OriginalBroadcastChannel
  if (OriginalStorage) {
    Object.defineProperty(window, 'localStorage', OriginalStorage)
  }
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function loginTab(rid: string | null) {
  const on = {
    isMine: (id: string) => id === rid,
    success: vi.fn(),
    error: vi.fn(),
  }
  cleanups.push(listenForSso(on))
  return on
}

function completeTab(error: 'no_access' | null = null) {
  const on = { ack: vi.fn(), stillOpen: vi.fn(), noAck: vi.fn() }
  cleanups.push(reportSsoResult({ requestId: RID, next: '/schedule', error }, on))
  return on
}

function blockStorage() {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('blocked', 'SecurityError')
    },
  })
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('openSsoTab', () => {
  it('opens a full new tab with a random rid and no popup features', () => {
    const rid = openSsoTab('/schedule?x=1')
    expect(rid).toMatch(/^[0-9a-f]{32}$/)
    expect(openSsoTab(null)).not.toBe(rid)
    expect(openSpy.mock.calls[0]).toEqual([
      `/auth/sso/start?mode=tab&rid=${rid}&next=%2Fschedule%3Fx%3D1`,
      '_blank',
    ])
    expect(assignSpy).not.toHaveBeenCalled()
  })

  it('falls back to same-tab redirect when window.open is blocked', () => {
    openSpy.mockReturnValue(null)
    expect(openSsoTab('/audit')).toBeNull()
    expect(assignSpy).toHaveBeenCalledWith(
      '/auth/sso/start?mode=redirect&next=%2Faudit',
    )
  })
})

for (const [transport, setup] of [
  ['BroadcastChannel', blockStorage],
  [
    'localStorage',
    () => {
      Reflect.set(globalThis, 'BroadcastChannel', undefined)
    },
  ],
  ['both transports', () => {}],
] as const) {
  describe(`handshake over ${transport}`, () => {
    beforeEach(() => {
      setup()
    })

    it('delivers success to every open login tab and acks the completing tab', async () => {
      const opener = loginTab(RID)
      const other = loginTab(null)
      const tab = completeTab()
      await wait(50)
      expect(opener.success).toHaveBeenCalledTimes(1)
      expect(other.success).toHaveBeenCalledTimes(1)
      expect(tab.ack).toHaveBeenCalledTimes(1)
      expect(tab.noAck).not.toHaveBeenCalled()
    })

    it('delivers errors only to the tab that started the request', async () => {
      const opener = loginTab(RID)
      const other = loginTab('rid-tab-b2')
      const tab = completeTab('no_access')
      await wait(50)
      expect(opener.error).toHaveBeenCalledWith('no_access')
      expect(other.error).not.toHaveBeenCalled()
      expect(tab.ack).toHaveBeenCalledTimes(1)
    })
  })
}

describe('completing tab', () => {
  it('continues in-tab after 1 second when no matching ack arrives', async () => {
    vi.useFakeTimers()
    const other = loginTab('rid-tab-b2')
    const outsider = new BroadcastChannel(SSO_CHANNEL_NAME)
    cleanups.push(() => outsider.close())
    const tab = completeTab('no_access')
    outsider.postMessage({ type: 'sso:ack', requestId: 'rid-tab-b2' })
    await vi.advanceTimersByTimeAsync(900)
    expect(tab.noAck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(tab.noAck).toHaveBeenCalledTimes(1)
    expect(tab.ack).not.toHaveBeenCalled()
    expect(other.error).not.toHaveBeenCalled()
  })

  it('notifies stillOpen after 300ms when the browser keeps the tab open', async () => {
    loginTab(RID)
    const tab = completeTab()
    await wait(450)
    expect(tab.ack).toHaveBeenCalledTimes(1)
    expect(tab.stillOpen).toHaveBeenCalledTimes(1)
    expect(tab.noAck).not.toHaveBeenCalled()
  })

  it('still receives an ack on a second mount (StrictMode)', async () => {
    loginTab(RID)
    const cancelled = { ack: vi.fn(), stillOpen: vi.fn(), noAck: vi.fn() }
    reportSsoResult({ requestId: RID, next: '/dashboard', error: null }, cancelled)()
    const tab = completeTab()
    await wait(50)
    expect(tab.ack).toHaveBeenCalledTimes(1)
  })
})

it('ignores malformed or foreign channel messages', async () => {
  const tab = loginTab(RID)
  const outsider = new BroadcastChannel(SSO_CHANNEL_NAME)
  cleanups.push(() => outsider.close())
  for (const msg of [
    null,
    'sso:done',
    { type: 'sso:done', ok: true },
    { type: 'other', requestId: RID, ok: true },
  ]) {
    outsider.postMessage(msg)
  }
  await wait(50)
  expect(tab.success).not.toHaveBeenCalled()
  expect(tab.error).not.toHaveBeenCalled()
})
