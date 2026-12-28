import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { ApiError } from '../api'
import { ReminderPhone } from '../components/PublicArt'
import { PublicBrand } from '../components/PublicBrand'
import { useLogin } from '../queries'

const loginSearchSchema = z.object({
  redirect: z.string().regex(/^\//).optional(),
})

export const Route = createFileRoute('/login')({
  head: () => ({ meta: [{ title: 'Masuk · New Reminders' }] }),
  validateSearch: (search) => loginSearchSchema.parse(search),
  component: LoginPage,
})

function loginErrorMessage(error: unknown): string {
  const status = error instanceof ApiError ? error.status : 0
  if (status === 401) return 'Email atau password salah. Coba lagi.'
  if (status === 429) return 'Terlalu banyak percobaan. Tunggu sebentar.'
  return 'Belum bisa masuk. Periksa koneksi, lalu coba lagi.'
}

function LoginPage() {
  const { redirect: redirectTo } = Route.useSearch()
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
    void navigate({ href: redirectTo || '/dashboard' })
  }

  return (
    <div className="public-page public-login">
      <header>
        <PublicBrand />
        <ReminderPhone className="public-art" />
      </header>
      <main>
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
            {login.error ? loginErrorMessage(login.error) : null}
          </p>
          <Button type="submit" loading={login.isPending}>
            Masuk
          </Button>
        </form>
      </main>
    </div>
  )
}
