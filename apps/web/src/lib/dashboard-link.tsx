import type { AppSidebarNavItem } from '@bpsprovkaltara/design-system'
import type { ReactNode } from 'react'

export function renderDashboardLink(
  item: AppSidebarNavItem,
  children: ReactNode,
) {
  return (
    <a href={item.href} onClick={(event) => event.preventDefault()}>
      {children}
    </a>
  )
}
