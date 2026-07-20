import { createFileRoute } from '@tanstack/react-router'
import { DashboardApp } from '../DashboardApp'

function Shell() {
  return (
    <DashboardApp />
  )
}

export const Route = createFileRoute('/$')({
  component: Shell,
})
