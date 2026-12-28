import { Link } from '@tanstack/react-router'
import { NewRemindersMark } from './NewRemindersMark'

export function PublicBrand() {
  return (
    <Link to="/" className="public-brand">
      <NewRemindersMark />
      New Reminders
    </Link>
  )
}
