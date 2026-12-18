import { DatePicker } from '@/components/ui/date-picker'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

type DashboardDatePickerProps = {
  label?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  clearable?: boolean
  className?: string
}

function parseDateValue(value: string) {
  if (!value) return undefined
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return undefined
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

function formatDateValue(date?: Date) {
  if (!date) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function getTodayValue() {
  return formatDateValue(new Date())
}

export function DashboardDatePicker({
  label,
  value,
  onChange,
  placeholder = 'Pilih tanggal',
  disabled = false,
  clearable = true,
  className,
}: DashboardDatePickerProps) {
  const selectedDate = parseDateValue(value)

  return (
    <div className={cn('space-y-2', className)} role="group" aria-label={label}>
      {label ? <Label>{label}</Label> : null}
      <DatePicker
        date={selectedDate}
        onChange={(date) => onChange(formatDateValue(date))}
        placeholder={placeholder}
        disabled={disabled}
        clearable={clearable}
      />
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          disabled={disabled}
          onClick={() => onChange(getTodayValue())}
        >
          Hari ini
        </Button>
        {clearable ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            disabled={disabled || !value}
            onClick={() => onChange('')}
          >
            Kosongkan
          </Button>
        ) : null}
      </div>
    </div>
  )
}
