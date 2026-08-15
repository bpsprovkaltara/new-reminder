import { useMatches } from '@tanstack/react-router'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@bpsprovkaltara/design-system'
import { AppLink } from '../lib/dashboard-link'

type RouteStaticData = {
  label?: string
  parentTo?: string
  parentLabel?: string
}

export function AppBreadcrumb() {
  const matches = useMatches()
  const leaf = matches[matches.length - 1]
  const data = leaf.staticData as RouteStaticData
  const label = data.label
  if (!label) return null

  if (data.parentTo && data.parentLabel) {
    return (
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <AppLink href={data.parentTo}>{data.parentLabel}</AppLink>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage className="font-medium">{label}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    )
  }

  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbPage className="font-medium">{label}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}