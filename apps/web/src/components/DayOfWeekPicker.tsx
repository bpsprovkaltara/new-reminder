import { Button } from '@bpsprovkaltara/design-system'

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
}: {
  value: number[]
  onChange: (next: number[]) => void
  disabled?: boolean
}) {
  function toggleDay(d: number) {
    onChange(
      value.includes(d)
        ? value.filter((x) => x !== d)
        : [...value, d].sort((a, b) => a - b),
    )
  }

  return (
    <div className="flex flex-wrap gap-2">
      {[0, 1, 2, 3, 4, 5, 6].map((d) => (
        <Button
          key={d}
          type="button"
          size="sm"
          variant={value.includes(d) ? 'default' : 'outline'}
          disabled={disabled}
          onClick={() => toggleDay(d)}
        >
          {DAY_LABELS[d]}
        </Button>
      ))}
    </div>
  )
}
