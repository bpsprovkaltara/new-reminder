'use client'

import * as React from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface FilterOption {
  value: string
  label: string
}

export type FilterField =
  | {
      type: 'search'
      id: string
      label: string
      value: string
      onChange: (value: string) => void
      placeholder?: string
    }
  | {
      type: 'select'
      id: string
      label: string
      value: string
      onChange: (value: string) => void
      options: FilterOption[]
      placeholder?: string
    }
  | {
      type: 'custom'
      id: string
      label?: string
      content: React.ReactNode
    }

export interface FilterBarProps {
  /** Composable filter fields. Preferred API. */
  filters?: FilterField[]
  /** Free-form filter content (alternative to `filters`). */
  children?: React.ReactNode
  onReset?: () => void
  onSubmit?: () => void
  resetLabel?: string
  /** When set with `onSubmit`, renders a primary submit control in the footer. */
  submitLabel?: string
  submitDisabled?: boolean
  className?: string
  /**
   * Skin visual. `surface` = `rounded-2xl border-border-subtle shadow-elevation-1`
   * (selaras `Card variant="surface"`). Default mempertahankan tampilan lama.
   */
  variant?: 'default' | 'surface'
  /** Accessible name for the search landmark. */
  'aria-label'?: string
  columns?: 2 | 3 | 4
}

const columnClass: Record<2 | 3 | 4, string> = {
  2: 'md:grid-cols-2',
  3: 'md:grid-cols-3',
  4: 'md:grid-cols-4',
}

function FilterFieldControl({ field }: { field: FilterField }) {
  if (field.type === 'custom') {
    return (
      <div className="space-y-2.5">
        {field.label ? <Label>{field.label}</Label> : null}
        {field.content}
      </div>
    )
  }

  if (field.type === 'search') {
    return (
      <div className="space-y-2.5">
        <Label htmlFor={field.id}>{field.label}</Label>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={field.id}
            value={field.value}
            onChange={(event) => field.onChange(event.target.value)}
            className="pl-9"
            placeholder={field.placeholder}
          />
        </div>
      </div>
    )
  }

  const triggerId = field.id
  return (
    <div className="space-y-2.5">
      <Label htmlFor={triggerId}>{field.label}</Label>
      <Select value={field.value} onValueChange={field.onChange}>
        <SelectTrigger id={triggerId}>
          <SelectValue placeholder={field.placeholder ?? field.options[0]?.label} />
        </SelectTrigger>
        <SelectContent>
          {field.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function FilterBar({
  filters,
  children,
  onReset,
  onSubmit,
  resetLabel = 'Reset filter',
  submitLabel,
  submitDisabled = false,
  className,
  variant = 'default',
  'aria-label': ariaLabel = 'Filter data',
  columns = 3,
}: FilterBarProps) {
  const hasComposable = Boolean(filters?.length || children)

  return (
    <form
      className={cn(
        'border bg-card p-4',
        variant === 'surface'
          ? 'rounded-2xl border-border-subtle shadow-elevation-1'
          : 'rounded-lg border-border-default',
        className
      )}
      role="search"
      aria-label={ariaLabel}
      data-slot="filter-bar"
      data-variant={variant}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit?.()
      }}
    >
      {filters?.length ? (
        <div className={cn('grid gap-4', columnClass[columns])}>
          {filters.map((field) => (
            <FilterFieldControl key={field.id} field={field} />
          ))}
        </div>
      ) : null}
      {children && !filters?.length ? (
        <div className="space-y-4">{children}</div>
      ) : null}
      {children && filters?.length ? <div className="mt-4">{children}</div> : null}
      {onReset || submitLabel ? (
        <div
          className={cn(
            'flex flex-wrap items-center justify-end gap-2',
            (filters?.length || children) && 'mt-4 border-t border-border pt-4',
          )}
        >
          {onReset ? (
            <Button type="button" variant="outline" onClick={onReset}>
              {resetLabel}
            </Button>
          ) : null}
          {submitLabel ? (
            <Button type="submit" disabled={submitDisabled}>
              {submitLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!hasComposable ? (
        <p className="text-sm text-muted-foreground">
          Sediakan `filters` atau `children`.
        </p>
      ) : null}
    </form>
  )
}
