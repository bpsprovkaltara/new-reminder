export type NavigationSource = {
  key: string
  href: string
  label: string
  icon?: unknown
}

export function activeNavigationId(view: string): string {
  if (view === 'reminder') return 'reminders'
  if (view === 'team') return 'teams'
  return view
}

export function activeNavigationIdFromPath(pathname: string): string {
  const seg = pathname.replace(/^\/+/, '').split('/')[0] || 'overview'
  if (seg === 'reminder') return 'reminders'
  if (seg === 'team') return 'teams'
  return seg
}

export function toNavigationGroups(
  monitoring: NavigationSource[],
  operational: NavigationSource[],
) {
  const mapItems = (items: NavigationSource[]) =>
    items.map(({ key, ...item }) => ({ ...item, id: key }))

  return [
    { id: 'monitoring', label: 'Pemantauan', items: mapItems(monitoring) },
    { id: 'operational', label: 'Operasional', items: mapItems(operational) },
  ]
}

export function offsetPagination(
  skip: number,
  pageSize: number,
  total: number,
) {
  const safePageSize = Math.max(1, pageSize)
  return {
    page: Math.floor(Math.max(0, skip) / safePageSize) + 1,
    pageSize: safePageSize,
    total: Math.max(0, total),
  }
}

export function deliveryFilterReset(resetVersion = 0) {
  return {
    date: '',
    status: '',
    reminderId: '',
    phone: '',
    resetVersion: resetVersion + 1,
  }
}

export function shouldAutoFetchDeliveryFilters(resetPending: boolean) {
  return !resetPending
}
