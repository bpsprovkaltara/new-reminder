import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { NewRemindersWordmark } from './NewRemindersWordmark'

describe('NewRemindersWordmark', () => {
  it('is announced by name, because its letters are outlines and not text', () => {
    render(
      <a href="/">
        <NewRemindersWordmark className="h-9" />
      </a>,
    )
    expect(screen.getByRole('link', { name: 'New Reminders' })).toBeTruthy()
  })
})
