import type { FormEvent, ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { fadeIn } from '@/lib/motion'

export type FormSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Omit when the sheet is opened from an external control (e.g. row edit). */
  trigger?: ReactNode
  title: string
  description?: string
  size?: 'md' | 'lg'
  error?: string | null
  /** True while the submit mutation is in flight — do not include list refetch. */
  busy?: boolean
  submitLabel: string
  cancelLabel?: string
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  children: ReactNode
}

export function FormSheet({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  size = 'md',
  error,
  busy = false,
  submitLabel,
  cancelLabel = 'Batal',
  onSubmit,
  children,
}: FormSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
      <SheetContent
        className={cn(
          'flex h-full w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md',
          size === 'lg' && 'sm:max-w-lg',
        )}
      >
        <SheetHeader className="shrink-0 space-y-1 border-b border-border px-4 py-4 pr-12 text-left">
          <SheetTitle className="text-base leading-snug">{title}</SheetTitle>
          {description ? (
            <SheetDescription className="text-sm leading-5">
              {description}
            </SheetDescription>
          ) : null}
        </SheetHeader>
        <form
          onSubmit={onSubmit}
          className="flex min-h-0 flex-1 flex-col"
          aria-busy={busy || undefined}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
            {error ? (
              <p
                role="alert"
                className={cn(
                  'rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive',
                  fadeIn,
                )}
              >
                {error}
              </p>
            ) : null}
            {children}
          </div>
          <SheetFooter className="mt-0 shrink-0 flex-row justify-end gap-2 border-t border-border bg-background px-4 py-3 sm:space-x-0">
            <SheetClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                {cancelLabel}
              </Button>
            </SheetClose>
            <Button type="submit" loading={busy} disabled={busy}>
              {submitLabel}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
