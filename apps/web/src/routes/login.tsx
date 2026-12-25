import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { LoginBrandPanel } from '../components/LoginBrandPanel'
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
    <div className="nr-landing">
      <LoginBrandPanel />

      <main className="nr-landing__form">
        <div className="w-full max-w-[400px]">
          {/* Logo untuk layar kecil, saat panel merek disembunyikan */}
          <div className="nr-enter mb-8 flex flex-col items-center gap-2 text-center lg:hidden">
            <NewRemindersMark className="size-14 text-content-brand" />
            <span className="font-display text-xl font-semibold tracking-wide text-foreground">
              New Reminders
            </span>
            <span className="text-sm text-muted-foreground">
              Pengingat WhatsApp BPS Kalimantan Utara
            </span>
          </div>

          <Card className="login-card nr-enter w-full rounded-2xl border-border/70 bg-card/80 shadow-xl backdrop-blur-sm">
            <CardHeader className="space-y-1 px-6 pb-4 pt-6 sm:px-8 sm:pb-5 sm:pt-8">
              <h2 className="font-display text-3xl font-semibold leading-none tracking-tight text-foreground">
                Selamat datang
              </h2>
              <p className="text-sm leading-5 text-muted-foreground">
                Masuk untuk mengelola pengingat WhatsApp
              </p>
            </CardHeader>
            <CardContent className="px-6 pb-6 pt-0 sm:px-8 sm:pb-8">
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
            </CardContent>
          </Card>

          <p className="mt-6 text-center text-xs text-muted-foreground">
            Butuh akses? Hubungi administrator sistem.
          </p>
        </div>
      </main>
    </div>
  )
}
