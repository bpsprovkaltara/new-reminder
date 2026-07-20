import { createFileRoute } from '@tanstack/react-router'
import { Toaster, TooltipProvider } from '@bpsprovkaltara/design-system'
import { DashboardApp } from '../DashboardApp'

export const Route = createFileRoute('/')({
  component: Home,
})

function Home() {
  return (
    <TooltipProvider>
      <DashboardApp />
      <Toaster />
    </TooltipProvider>
  )
}
