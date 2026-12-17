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

export type FormSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  title: string
  description?: string
  size?: 'md' | 'lg'
  error?: string | null
  busy?: boolean
  submitLabel: string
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
  onSubmit,
  children,
}: FormSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent
        className={cn(
          'w-full gap-0 overflow-hidden sm:max-w-md',
          size === 'lg' && 'sm:max-w-lg',
        )}
      >
        <SheetHeader className="shrink-0 pr-10">
          <SheetTitle>{title}</SheetTitle>
          {description ? <SheetDescription>{description}</SheetDescription> : null}
        </SheetHeader>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {children}
          </div>
          <SheetFooter className="shrink-0">
            <SheetClose asChild>
              <Button type="button" variant="outline">
                Tutup
              </Button>
            </SheetClose>
            <Button type="submit" disabled={busy}>
              {submitLabel}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
