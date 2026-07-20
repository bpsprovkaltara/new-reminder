import { createFileRoute } from '@tanstack/react-router'
import { DashboardApp } from '../DashboardApp'

export const Route = createFileRoute('/')({
  component: Home,
})

function Home() {
  return (
    <DashboardApp />
  )
}
