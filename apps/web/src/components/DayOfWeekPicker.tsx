import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export const DAY_LABELS = [
  'Min',
  'Sen',
  'Sel',
  'Rab',
  'Kam',
  'Jum',
  'Sab',
] as const

export function DayOfWeekPicker({
  value,
  onChange,
  disabled = false,
  className,
}: {
  value: number[]
  onChange: (next: number[]) => void
  disabled?: boolean
  className?: string
}) {
  function toggleDay(d: number) {
    onChange(
      value.includes(d)
        ? value.filter((x) => x !== d)
        : [...value, d].sort((a, b) => a - b),
    )
  }

  return (
    <div
      role="group"
      aria-label="Hari dalam seminggu"
      className={cn('flex flex-wrap gap-2', className)}
    >
      {[0, 1, 2, 3, 4, 5, 6].map((d) => {
        const selected = value.includes(d)
        return (
          <Button
            key={d}
            type="button"
            size="sm"
            variant={selected ? 'default' : 'outline'}
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => toggleDay(d)}
          >
            {DAY_LABELS[d]}
          </Button>
        )
      })}
    </div>
  )
}
