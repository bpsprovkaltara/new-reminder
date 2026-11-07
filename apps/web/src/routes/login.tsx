import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
      <div className="w-full max-w-sm">
        <Card className="login-card w-full">
          <CardHeader className="space-y-1 px-6 pb-4 pt-6 text-center sm:px-8 sm:pb-5 sm:pt-8">
            <CardTitle className="font-display text-2xl text-foreground">
              Reminder Ops
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Masuk untuk mengelola pengingat
            </p>
          </CardHeader>
          <CardContent className="px-6 pb-6 pt-0 sm:px-8 sm:pb-8">
            <form
              onSubmit={(e) => void onSubmit(e)}
              className="flex flex-col gap-4"
              aria-label="Form login"
            >
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(ev) => setEmail(ev.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(ev) => setPassword(ev.target.value)}
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <Button type="submit" className="w-full" disabled={login.isPending}>
                {login.isPending ? 'Memproses…' : 'Login'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}