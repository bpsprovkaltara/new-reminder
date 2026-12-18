import type { ReactNode } from 'react'

import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

export type FormFieldProps = {
  /** Associates the label with a control via `htmlFor` / `id`. */
  id?: string
  label: string
  hint?: ReactNode
  className?: string
  children: ReactNode
}

/** Consistent label + control + optional hint for drawer and page forms. */
export function FormField({
  id,
  label,
  hint,
  className,
  children,
}: FormFieldProps) {
  return (
    <div className={cn('space-y-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  )
}
