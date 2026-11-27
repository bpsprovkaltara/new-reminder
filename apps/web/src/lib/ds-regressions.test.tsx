import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppShell } from '@/components/ui/app-shell'
import { ConfirmDialog } from '@/components/ui/confirm-action-dialog'
import { FilterBar } from '@/components/ui/filter-bar'
import { TablePagination } from '@/components/ui/table-pagination'
import { describe, expect, it, vi } from 'vitest'
import { renderDashboardLink } from './dashboard-link'

describe('design-system adoption regressions', () => {
  it('prevents native navigation for AppShell links', () => {
    window.history.replaceState({}, '', '/')
    render(
      <AppShell
        groups={[
          {
            title: 'Operasional',
            items: [{ id: 'users', label: 'Pengguna', href: '/users' }],
          },
        ]}
        renderLink={renderDashboardLink}
        onNavigate={(item) => window.history.pushState({}, '', item.href)}
      >
        Konten
      </AppShell>,
    )
    expect(
      fireEvent.click(screen.getAllByRole('link', { name: 'Pengguna' })[0]),
    ).toBe(false)
    expect(window.location.pathname).toBe('/users')
  })

  it('keeps a failed confirmation open and renders its error', async () => {
    render(
      <ConfirmDialog
        trigger={<button type="button">Buka</button>}
        title="Hapus"
        showReason={false}
        error="Gagal menghapus"
        onConfirm={async () => false}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Buka' }))
    fireEvent.click(screen.getByRole('button', { name: 'Konfirmasi' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.getByText('Gagal menghapus')).toBeTruthy()
  })

  it('submits on Enter and resets through FilterBar controls', () => {
    const onSubmit = vi.fn()
    const onReset = vi.fn()
    render(
      <FilterBar onSubmit={onSubmit} onReset={onReset}>
        <input aria-label="Nomor" />
      </FilterBar>,
    )
    fireEvent.keyDown(screen.getByLabelText('Nomor'), {
      key: 'Enter',
      code: 'Enter',
    })
    fireEvent.submit(screen.getByRole('search'))
    fireEvent.click(screen.getByRole('button', { name: /reset/i }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  it('uses a 1-based current page contract', () => {
    render(
      <TablePagination
        page={2}
        pageSize={10}
        total={25}
        onPageChange={() => undefined}
      />,
    )
    expect(
      screen.getByRole('link', { name: '2' }).getAttribute('aria-current'),
    ).toBe('page')
  })
})
