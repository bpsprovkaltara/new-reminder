import type { ReactElement, ReactNode } from 'react'

// Exercise the page's real options and change handlers without Radix portals in jsdom.
export function Select({
  value,
  onValueChange,
  children: [trigger, content],
}: {
  value: string
  onValueChange: (value: string) => void
  children: [ReactElement<{ id: string }>, ReactNode]
}) {
  return (
    <select
      id={trigger.props.id}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {content}
    </select>
  )
}

export const SelectTrigger = () => null
export const SelectValue = () => null
export const SelectContent = ({ children }: { children: ReactNode }) => children
export function SelectItem({
  value,
  children,
}: {
  value: string
  children: ReactNode
}) {
  return <option value={value}>{children}</option>
}
