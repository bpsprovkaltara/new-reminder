/** StatusBadge variants supported by the BPS design system (registry copy). */
export type StatusTone =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'
  | 'draft'
  | 'pending'
  | 'revised'
  | 'approved'

export function activeTone(isActive: boolean): StatusTone {
  return isActive ? 'approved' : 'destructive'
}

export function deliveryStatusTone(status: string): StatusTone {
  if (status === 'SENT') return 'approved'
  if (status === 'FAILED') return 'destructive'
  if (status === 'EXPIRED') return 'revised'
  if (status === 'SKIPPED' || status === 'QUEUED') return 'pending'
  return 'pending'
}

export type WaConnectionStatus =
  'connected' | 'disconnected' | 'unreachable' | 'unknown' | string

export function waStatusTone(status: WaConnectionStatus): StatusTone {
  if (status === 'connected') return 'approved'
  if (status === 'disconnected') return 'destructive'
  if (status === 'unreachable' || status === 'unknown') return 'pending'
  return 'default'
}

/** Dot indicator classes using semantic tokens (not raw emerald/rose/amber). */
export function waStatusDotClass(status: WaConnectionStatus): string {
  if (status === 'connected') return 'bg-success'
  if (status === 'disconnected') return 'bg-destructive'
  if (status === 'unreachable' || status === 'unknown') return 'bg-warning'
  return 'bg-muted-foreground/40'
}
