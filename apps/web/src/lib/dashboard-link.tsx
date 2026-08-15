import { useNavigate } from '@tanstack/react-router'
import type { AppSidebarNavItem } from '@bpsprovkaltara/design-system'
import type { MouseEvent, ReactNode } from 'react'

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

export function AppLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  const navigate = useNavigate()

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented) return
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    void navigate({ href })
  }

  return (
    <a href={href} onClick={onClick}>
      {children}
    </a>
  )
}
