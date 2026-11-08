import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FormSheet } from './form-sheet'

function renderSheet(onSubmit = vi.fn()) {
  render(
    <FormSheet
      open
      onOpenChange={() => undefined}
      trigger={<button type="button">Buka</button>}
      title="Tambah cuti"
      error="Gagal menyimpan"
      submitLabel="Simpan"
      onSubmit={onSubmit}
    >
      <label htmlFor="alasan">Alasan</label>
      <input id="alasan" />
    </FormSheet>,
  )
  return onSubmit
}

describe('FormSheet', () => {
  it('keeps the title outside the scrolling body and pads that body', () => {
    renderSheet()
    const title = screen.getByRole('heading', { name: 'Tambah cuti' })
    const body = screen.getByText('Alasan').parentElement
    expect(body?.className).toContain('px-4')
    expect(body?.className).toContain('overflow-y-auto')
    expect(body?.contains(title)).toBe(false)
  })

  it('puts the submit button in the footer, outside the scrolling body', () => {
    renderSheet()
    const submit = screen.getByRole('button', { name: 'Simpan' })
    const body = screen.getByText('Alasan').parentElement
    const footer = submit.parentElement
    expect(footer?.getAttribute('data-slot')).toBe('sheet-footer')
    expect(body?.contains(submit)).toBe(false)
  })

  it('does not submit when Tutup is pressed', () => {
    const onSubmit = renderSheet()
    const close = screen.getAllByRole('button', { name: 'Tutup' }).at(-1)
    expect(close).toBeTruthy()
    fireEvent.click(close!)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('renders the error inside the body', () => {
    renderSheet()
    const error = screen.getByText('Gagal menyimpan')
    const body = screen.getByText('Alasan').parentElement
    expect(body?.contains(error)).toBe(true)
  })
})
