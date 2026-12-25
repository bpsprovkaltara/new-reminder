import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LoginBrandPanel } from './LoginBrandPanel'

describe('LoginBrandPanel', () => {
  it('shows the New Reminders name, headline and BPS copyright', () => {
    render(<LoginBrandPanel />)
    const panel = screen.getByRole('complementary', {
      name: 'Tentang New Reminders',
    })
    expect(within(panel).getByText('New Reminders')).toBeTruthy()
    expect(
      within(panel).getByRole('heading', { level: 1 }).textContent,
    ).toContain('setiap balasan tercatat')
    expect(
      within(panel).getByText(
        /Badan Pusat Statistik Provinsi\s+Kalimantan Utara/,
      ),
    ).toBeTruthy()
  })

  it('lists three highlights', () => {
    render(<LoginBrandPanel />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })

  it('hides the decorative chat preview from assistive technology', () => {
    const { container } = render(<LoginBrandPanel />)
    const preview = container.querySelector('.nr-chat')
    expect(preview?.getAttribute('aria-hidden')).toBe('true')
  })
})
