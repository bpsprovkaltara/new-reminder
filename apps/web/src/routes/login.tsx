import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  SSO_ERROR_MESSAGES,
  internalPath,
  parseSsoError,
} from '@new-reminder/shared'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { ApiError } from '../api'
import { ReminderPhone } from '../components/PublicArt'
import { PublicBrand } from '../components/PublicBrand'
import { listenForSso, openSsoTab } from '../lib/sso-handshake'
import { useLogin, useSsoStatus } from '../queries'

const loginSearchSchema = z.object({
  redirect: z.string().optional().catch(undefined),
  next: z.string().optional().catch(undefined),
  local: z
    .union([z.literal(1), z.literal('1')])
    .transform(() => 1 as const)
    .optional()
    .catch(undefined),
  sso_error: z.string().optional().catch(undefined),
  logged_out: z
    .union([z.literal(1), z.literal('1')])
    .transform(() => 1 as const)
    .optional()
    .catch(undefined),
})

export const Route = createFileRoute('/login')({
  head: () => ({ meta: [{ title: 'Masuk · New Reminders' }] }),
  validateSearch: (search) => loginSearchSchema.parse(search),
  component: LoginPage,
})

const SSO_STATUS_TEXT = {
  idle: '',
  waiting:
    'Selesaikan proses masuk di tab baru. Tekan tombol lagi bila tab itu tertutup.',
  success: 'Berhasil masuk. Membuka New Reminders…',
} as const

function loginErrorMessage(error: unknown): string {
  const status = error instanceof ApiError ? error.status : 0
  if (status === 401) return 'Email atau password salah. Coba lagi.'
  if (status === 429) return 'Terlalu banyak percobaan. Tunggu sebentar.'
  return 'Belum bisa masuk. Periksa koneksi, lalu coba lagi.'
}

function LoginSso({ next, notice }: { next: string; notice?: string }) {
  const [error, setError] = useState(notice)
  const [status, setStatus] = useState<keyof typeof SSO_STATUS_TEXT>('idle')
  const requestId = useRef<string | null>(null)

  useEffect(() => {
    setError(notice)
  }, [notice])

  useEffect(
    () =>
      listenForSso({
        isMine: (rid) => requestId.current === rid,
        success: () => {
          setError(undefined)
          setStatus('success')
          window.location.replace(next)
        },
        error: (code) => {
          setStatus('idle')
          setError(SSO_ERROR_MESSAGES[code])
        },
      }),
    [next],
  )

  function handleClick() {
    setError(undefined)
    const rid = openSsoTab(next)
    if (rid) {
      requestId.current = rid
      setStatus('waiting')
    }
  }

  return (
    <section className="public-login__panel" aria-label="Masuk dengan SSO">
      <h1>Masuk</h1>
      <p id="sso-error" role="alert">
        {error ?? null}
      </p>
      <Button
        type="button"
        loading={status === 'success'}
        onClick={handleClick}
      >
        Masuk dengan SSO BPS Kaltara
      </Button>
      <Link
        to="/login"
        search={{ local: 1, next }}
        className="public-login__secondary"
      >
        Akses admin darurat
      </Link>
      <p role="status" aria-live="polite" className="public-login__status">
        {SSO_STATUS_TEXT[status]}
      </p>
    </section>
  )
}

function LocalLoginForm({ next, notice }: { next: string; notice?: string }) {
  const navigate = useNavigate()
  const login = useLogin()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    try {
      await login.mutateAsync({ email, password })
    } catch {
      return // login.error shows it
    }
    void navigate({ href: next })
  }

  const alertMessage = login.error ? loginErrorMessage(login.error) : notice

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      aria-label="Form login"
      aria-busy={login.isPending || undefined}
    >
      <h1>Masuk</h1>
      <FormField id="email" label="Email">
        <Input
          id="email"
          type="email"
          required
          autoComplete="email"
          autoFocus
          aria-describedby="login-error"
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
        />
      </FormField>
      <FormField id="password" label="Password">
        <Input
          id="password"
          type="password"
          required
          autoComplete="current-password"
          aria-describedby="login-error"
          value={password}
          onChange={(ev) => setPassword(ev.target.value)}
        />
      </FormField>
      <p id="login-error" role="alert">
        {alertMessage ?? null}
      </p>
      <Button type="submit" loading={login.isPending}>
        Masuk
      </Button>
    </form>
  )
}

function LoginPage() {
  const { redirect: redirectTo, next, local, sso_error: ssoError } =
    Route.useSearch()
  const safeNext = internalPath(next ?? redirectTo)
  const isLocal = local === 1
  const ssoStatus = useSsoStatus(!isLocal)
  const parsedError = parseSsoError(ssoError)
  const notice = parsedError ? SSO_ERROR_MESSAGES[parsedError] : undefined

  return (
    <div className="public-page public-login">
      <header>
        <PublicBrand />
        <ReminderPhone className="public-art" />
      </header>
      <main>
        {!isLocal && ssoStatus.isPending ? (
          <section
            className="public-login__panel"
            role="status"
            aria-live="polite"
          >
            <h1>Masuk</h1>
            <p className="public-login__status">Memuat opsi masuk…</p>
          </section>
        ) : !isLocal && ssoStatus.data?.enabled ? (
          <LoginSso next={safeNext} notice={notice} />
        ) : (
          <LocalLoginForm next={safeNext} notice={notice} />
        )}
      </main>
    </div>
  )
}
