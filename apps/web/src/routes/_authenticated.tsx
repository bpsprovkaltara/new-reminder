import { createFileRoute, redirect } from '@tanstack/react-router'
import { AuthenticatedShell } from '../components/AuthenticatedShell'
import { SessionPending } from '../components/SessionPending'
import { meQuery } from '../queries/auth'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.fetchQuery(meQuery)
    if (!me) throw redirect({ to: '/login', search: { redirect: location.href } })
    return { me }
  },
  pendingComponent: SessionPending,
  component: AuthenticatedShell,
})
