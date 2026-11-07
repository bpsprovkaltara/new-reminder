import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { RefreshCcw } from 'lucide-react'

export function RefreshButton({
  onClick,
  busy = false,
  label = 'Muat ulang',
  iconOnly = false,
  className,
}: {
  onClick: () => void
  busy?: boolean
  label?: string
  iconOnly?: boolean
  className?: string
}) {
  return (
    <Button
      type="button"
      variant={iconOnly ? 'ghost' : 'outline'}
      size="sm"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      className={className}
    >
      <RefreshCcw
        className={cn(
          iconOnly ? 'h-4 w-4' : 'mr-2 h-4 w-4',
          busy && 'animate-spin',
        )}
      />
      {iconOnly ? null : label}
    </Button>
  )
}
