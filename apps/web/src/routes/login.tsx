import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { LoginFacts, LoginIntro } from '../components/LoginIntro'
import { NewRemindersMark } from '../components/NewRemindersMark'
import { loginErrorMessage } from '../lib/login-error'
import { useLogin } from '../queries'

const loginSearchSchema = z.object({
  redirect: z.string().regex(/^\//).optional(),
})

export const Route = createFileRoute('/login')({
  validateSearch: (search) => loginSearchSchema.parse(search),
  component: LoginPage,
})

function LoginPage() {
  const { redirect: redirectTo } = Route.useSearch()
  const navigate = useNavigate()
  const login = useLogin()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      await login.mutateAsync({ email, password })
      navigate({ href: redirectTo || '/' })
    } catch (err) {
      setError(loginErrorMessage(err))
    }
  }

  return (
    <div className="nr-login">
      <header className="nr-login__bar">
        <span className="nr-login__brand">
          <NewRemindersMark className="size-9 text-content-brand" />
          New Reminders
        </span>
        <span className="nr-login__owner">BPS Provinsi Kalimantan Utara</span>
      </header>

      <main className="nr-login__main">
        <LoginIntro />

        <section
          className="nr-login__form"
          aria-labelledby="nr-login-form-title"
        >
          <h2 id="nr-login-form-title" className="nr-login__form-title">
            Masuk
          </h2>
          <p className="nr-login__form-hint">
            Gunakan akun admin yang diberikan administrator sistem.
          </p>
          <form
            onSubmit={(e) => void onSubmit(e)}
            className="flex flex-col gap-4"
            aria-label="Form login"
            aria-busy={login.isPending || undefined}
          >
            <FormField id="email" label="Email">
              <Input
                id="email"
                type="email"
                required
                autoComplete="email"
                autoFocus
                placeholder="nama@bps.go.id"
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
                value={password}
                onChange={(ev) => setPassword(ev.target.value)}
              />
            </FormField>
            {error ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              className="w-full"
              loading={login.isPending}
              disabled={login.isPending}
            >
              Masuk
            </Button>
          </form>
        </section>

        <LoginFacts />
      </main>

      <footer className="nr-login__foot">
        &copy; {new Date().getFullYear()} Badan Pusat Statistik Provinsi
        Kalimantan Utara
      </footer>
    </div>
  )
}
