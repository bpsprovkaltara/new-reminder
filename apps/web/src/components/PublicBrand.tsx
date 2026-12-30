import { Link } from '@tanstack/react-router'
import { NewRemindersWordmark } from './NewRemindersWordmark'

export function PublicBrand() {
  return (
    <Link to="/" className="public-brand">
      <NewRemindersWordmark />
    </Link>
  )
}
