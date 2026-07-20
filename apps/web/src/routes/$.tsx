import { createFileRoute } from '@tanstack/react-router'
import { Toaster, TooltipProvider } from '@bpsprovkaltara/design-system'
import { DashboardApp } from '../DashboardApp'

function Shell() {
  return (
    <TooltipProvider>
      <DashboardApp />
      <Toaster />
    </TooltipProvider>
  )
}

export const Route = createFileRoute('/$')({
  component: Shell,
})
