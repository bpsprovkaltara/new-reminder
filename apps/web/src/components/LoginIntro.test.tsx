import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LoginFacts, LoginIntro } from './LoginIntro'

describe('LoginIntro', () => {
  it('shows one headline and one sentence', () => {
    render(<LoginIntro />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(
      'balasan yang tercatat',
    )
    expect(screen.getByText(/BPS Provinsi Kalimantan Utara/)).toBeTruthy()
  })
})

describe('LoginFacts', () => {
  it('lists the three things the app does', () => {
    render(<LoginFacts />)
    const list = screen.getByRole('list', {
      name: 'Yang dikerjakan New Reminders',
    })
    expect(list.querySelectorAll('li')).toHaveLength(3)
    expect(screen.getByText('Tindak lanjut')).toBeTruthy()
  })
})
