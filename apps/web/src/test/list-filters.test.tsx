import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderWithRouter } from './router-test-utils'
import { chooseOption } from './select-utils'


afterEach(() => {
  vi.unstubAllGlobals()
})

async function renderList(
  path: string,
  endpoint: string,
  data: unknown,
  extra: Record<string, unknown> = {},
) {
  const responses: Record<string, unknown> = {
    ...extra,
    '/api/v1/auth/me': { kind: 'admin', email: 'admin@example.com' },
    '/api/v1/status': { whatsapp: 'connected', reconnectAttempts: 0 },
    '/api/v1/wa/qr': { connected: true, qr: null },
    [endpoint]: data,
  }
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    return url in responses
      ? Response.json(responses[url])
      : new Response(null, { status: 404 })
  })
  const { router } = renderWithRouter({ initialEntries: [path] })
  await screen.findByRole('search')
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  return { router }
}

function openFilter() {
  fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
}

// The toolbar searches after a short pause in typing.
async function typeSearch(value: string, gone: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
  await waitFor(() => expect(screen.queryAllByText(gone)).toHaveLength(0))
}

it('filters leave by status and restores all mute windows on reset', async () => {
  const dates = { startDate: '2026-12-20', endDate: '2026-12-22' }
  const { router } = await renderList(
    '/leaves',
    '/api/v1/leaves?take=100',
    {
      leaves: [
        {
          ...dates,
          id: 1,
          phone: '6281111111111',
          reason: 'Dinas',
          source: 'admin',
          status: 'approved',
        },
        {
          ...dates,
          id: 2,
          phone: '6282222222222',
          reason: 'Cuti',
          source: 'self_service',
          status: 'cancelled',
        },
      ],
    },
  )
  await screen.findAllByText('6282222222222')
  openFilter()
  const source = screen.getByRole('combobox', { name: 'Sumber' })
  await chooseOption(source, 'Mandiri (#cuti)')
  expect(screen.queryAllByText('6281111111111')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  fireEvent.click(screen.getByRole('button', { name: 'Disetujui' }))
  expect(screen.getAllByText('6281111111111')).not.toHaveLength(0)
  expect(screen.queryAllByText('6282222222222')).toHaveLength(0)
  expect(router.state.location.href).toBe('/leaves')
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getAllByText('6282222222222')).not.toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
})

it('loads a whole year from the server and combines it with name and type filters', async () => {
  const year = String(new Date().getFullYear())
  const { router } = await renderList(
    '/holidays',
    '/api/v1/holidays?limit=60',
    {
      holidays: [
        { date: `${year}-12-25`, name: 'Natal', is_national: true },
        { date: `${year}-12-26`, name: 'Cuti Natal', is_national: false },
        { date: `${Number(year) + 1}-01-01`, name: 'Tahun Baru depan', is_national: true },
      ],
    },
    {
      [`/api/v1/holidays?year=${year}`]: {
        holidays: [
          { date: `${year}-01-01`, name: 'Tahun Baru lampau', is_national: true },
          { date: `${year}-12-25`, name: 'Natal', is_national: true },
          { date: `${year}-12-26`, name: 'Cuti Natal', is_national: false },
        ],
      },
    },
  )
  await screen.findAllByText('Natal')
  expect(screen.queryAllByText('Tahun Baru lampau')).toHaveLength(0)
  openFilter()
  await chooseOption(screen.getByRole('combobox', { name: 'Tahun' }), year)
  await screen.findAllByText('Tahun Baru lampau')
  expect(screen.queryAllByText('Tahun Baru depan')).toHaveLength(0)
  await typeSearch('natal', 'Tahun Baru lampau')
  fireEvent.click(screen.getByRole('button', { name: 'Manual' }))
  expect(screen.getAllByText('Cuti Natal')).not.toHaveLength(0)
  expect(screen.queryAllByText('Natal')).toHaveLength(0)
  expect(router.state.location.href).toBe('/holidays')
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await screen.findAllByText('Tahun Baru depan')
  expect(screen.queryAllByText('Tahun Baru lampau')).toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
})

it('searches audit actions locally and hides reset again after clearing', async () => {
  const createdAt = '2026-12-20T00:00:00Z'
  const { router } = await renderList('/audit', '/api/v1/audit-logs', {
    logs: [
      {
        id: '1',
        createdAt,
        action: 'leave_cancel',
        targetType: 'leave',
        targetId: '101',
      },
      {
        id: '2',
        createdAt,
        action: 'holiday_create',
        targetType: 'holiday',
        targetId: null,
      },
    ],
  })
  await screen.findAllByText('holiday_create')
  openFilter()
  const target = screen.getByRole('combobox', { name: 'Target' })
  await chooseOption(target, 'holiday')
  expect(screen.queryAllByText('leave_cancel')).toHaveLength(0)
  expect(screen.getAllByText('holiday_create')).not.toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  await typeSearch('CANCEL', 'holiday_create')
  expect(screen.getAllByText('leave_cancel')).not.toHaveLength(0)
  expect(router.state.location.href).toBe('/audit')
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getAllByText('holiday_create')).not.toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
})
