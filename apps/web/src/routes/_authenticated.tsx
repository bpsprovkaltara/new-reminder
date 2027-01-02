import { createFileRoute, redirect } from '@tanstack/react-router'
import { getCookie } from '../api'
import { AuthenticatedShell } from '../components/AuthenticatedShell'
import { SessionPending } from '../components/SessionPending'
import { meQuery } from '../queries/auth'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.fetchQuery(meQuery)
    if (!me) {
      throw redirect({
        to: '/login',
        search: { redirect: location.href },
        // Only the server can start the silent SSO check. It sends a valid session back here,
        // so while session cookies remain (a failing /me) stay in the app instead of looping.
        reloadDocument: !getCookie('web_csrf'),
      })
    }
    return { me }
  },
  pendingComponent: SessionPending,
  component: AuthenticatedShell,
})
