import { createFileRoute, redirect } from '@tanstack/react-router'
import type { Me } from '@new-reminder/shared'
import { api } from '../api'
import { queryKeys } from '../lib/query-keys'
import { AuthenticatedShell } from '../components/AuthenticatedShell'

async function fetchMeOrNull() {
  try {
    return await api<Me>('/api/v1/auth/me')
  } catch {
    return null
  }
}

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.fetchQuery({
      queryKey: queryKeys.me,
      queryFn: fetchMeOrNull,
    })
    if (!me) throw redirect({ to: '/login', search: { redirect: location.href } })
    return { me }
  },
  pendingComponent: SessionPending,
  component: AuthenticatedShell,
})

function SessionPending() {
  return (
    <main className="login-screen w-full bg-gradient-to-br from-background via-background to-muted/30 p-4 sm:p-6">
      {/* Fades in after 150ms so a fast session check does not flash. */}
      <div
        role="status"
        className="flex items-center gap-3 rounded-xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground shadow-sm animate-in fade-in-0 duration-200 ease-out delay-150 fill-mode-backwards"
      >
        <div
          className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent"
          aria-hidden
        />
        <span>Memuat sesi dashboard…</span>
      </div>
    </main>
  )
}