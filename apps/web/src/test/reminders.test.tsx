import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { DatePickerProps } from '@/components/ui/date-picker'
import { renderWithRouter } from './router-test-utils'

const toastSpy = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toasts: [], toast: toastSpy, dismiss: vi.fn() }),
  toast: (...args: unknown[]) => toastSpy(...args),
}))

vi.mock('@/components/form-sheet', () => ({
  FormSheet: ({
    open,
    onOpenChange,
    trigger,
    title,
    error,
    submitLabel,
    onSubmit,
    children,
  }: {
    open: boolean
    onOpenChange: (next: boolean) => void
    trigger?: ReactNode
    title: string
    error?: string | null
    submitLabel: string
    onSubmit: (e: React.FormEvent<HTMLFormElement>) => void
    children: ReactNode
  }) => (
    <div>
      {trigger ? <div onClick={() => onOpenChange(true)}>{trigger}</div> : null}
      {open ? (
        <div role="dialog" aria-label={title}>
          <form onSubmit={onSubmit}>
            {error ? <p role="alert">{error}</p> : null}
            {children}
            <button type="submit">{submitLabel}</button>
          </form>
        </div>
      ) : null}
    </div>
  ),
}))

vi.mock('@/components/ui/confirm-action-dialog', () => ({
  ConfirmDialog: () => null,
}))

vi.mock('@/components/ui/select', () => import('./inline-select'))

vi.mock('@/components/ui/date-picker', () => ({
  DatePicker: ({ id, onChange }: DatePickerProps) => (
    <button type="button" id={id} onClick={() => onChange?.(new Date(2026, 11, 30))}>
      30 Desember 2026
    </button>
  ),
}))

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ADMIN_ME = { kind: 'admin', email: 'admin@example.com' }
const STATUS = {
  whatsapp: 'connected',
  reconnectAttempts: 0,
  adminPhone: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}
const WA_QR = {
  connected: true,
  qr: null,
  dataUrl: null,
  generatedAt: null,
  pairing: { enabled: false, phone: null, code: null, generatedAt: null },
}

describe('Reminders page generic engine UI', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    toastSpy.mockReset()
  })

  function renderReminders() {
    const createdPayloads: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url.endsWith('/api/v1/auth/me')) return jsonResponse(ADMIN_ME)
        if (url.endsWith('/api/v1/status')) return jsonResponse(STATUS)
        if (url.endsWith('/api/v1/wa/qr')) return jsonResponse(WA_QR)
        if (url.endsWith('/api/v1/reminders') && method === 'GET') {
          return jsonResponse({
            reminders: [
              {
                id: 'rapat_khusus',
                title: 'Rapat Khusus',
                time: '09:00',
                scheduleType: 'once',
                onceDate: '2026-12-30',
                monthlyDayRule: null,
                days: [],
                messageTemplate: 'Halo {name}',
                followupTemplate: null,
                confirmedTemplate: null,
                ackMode: 'none',
                ackKeywords: null,
                followupStrategy: 'none',
                followupIntervalMinutes: null,
                followupIntervals: null,
                target: 'all_active',
                maxFollowups: 0,
                respectHolidays: false,
                respectWorkingDays: false,
                respectMute: false,
                isActive: true,
              },
              {
                id: 'laporan_bulanan',
                title: 'Laporan Bulanan',
                time: '14:00',
                scheduleType: 'monthly',
                onceDate: null,
                monthlyDayRule: 'first_workday',
                days: [],
                messageTemplate: 'Halo {name}',
                followupTemplate: null,
                confirmedTemplate: null,
                ackMode: 'any_reply',
                ackKeywords: null,
                followupStrategy: 'periodic',
                followupIntervalMinutes: 15,
                followupIntervals: null,
                target: 'all_active',
                maxFollowups: 2,
                respectHolidays: true,
                respectWorkingDays: true,
                respectMute: true,
                isActive: true,
              },
              {
                id: 'evaluasi_tahunan',
                title: 'Evaluasi Tahunan',
                time: '10:00',
                scheduleType: 'weekly',
                days: [1],
                target: 'all_active',
                isActive: false,
              },
            ],
          })
        }
        if (url.endsWith('/api/v1/reminders') && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          createdPayloads.push(parsed)
          return jsonResponse({ ok: true, id: parsed.id })
        }
        if (url.includes('/api/v1/reminders/')) {
          return jsonResponse({ reminder: createdPayloads[0] ?? null, participants: [] })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    return { ...renderWithRouter({ initialEntries: ['/reminders'] }), createdPayloads }
  }

  it('shows only active reminders by default and combines status chips with search and reset', async () => {
    const view = renderReminders()
    const filters = within(await view.findByRole('search', { name: 'Filter reminder' }))
    await view.findAllByText('Rapat Khusus')
    expect(view.queryAllByText('Evaluasi Tahunan')).toHaveLength(0)
    expect(filters.getByRole('button', { name: 'Aktif', pressed: true })).toBeTruthy()
    expect(filters.queryByRole('button', { name: /Reset/ })).toBeNull()

    fireEvent.click(filters.getByRole('button', { name: 'Nonaktif' }))
    expect(view.getAllByText('Evaluasi Tahunan')).not.toHaveLength(0)
    expect(view.queryAllByText('Rapat Khusus')).toHaveLength(0)
    expect(filters.queryByRole('button', { name: /Reset/ })).not.toBeNull()

    fireEvent.click(filters.getByRole('button', { name: 'Semua' }))
    expect(view.getAllByText('Rapat Khusus')).not.toHaveLength(0)
    expect(view.getAllByText('Evaluasi Tahunan')).not.toHaveLength(0)

    const search = filters.getByRole('textbox', { name: 'Cari ID atau judul' })
    fireEvent.change(search, { target: { value: ' EVALUASI_TAHUNAN ' } })
    expect(view.getAllByText('Evaluasi Tahunan')).not.toHaveLength(0)
    expect(view.queryAllByText('Rapat Khusus')).toHaveLength(0)

    fireEvent.click(filters.getByRole('button', { name: 'Aktif' }))
    expect(view.queryAllByText('Evaluasi Tahunan')).toHaveLength(0)
    expect(view.queryAllByText('Rapat Khusus')).toHaveLength(0)

    fireEvent.click(filters.getByRole('button', { name: 'Nonaktif' }))
    fireEvent.click(filters.getByRole('button', { name: /Reset/ }))
    expect(view.getAllByText('Rapat Khusus')).not.toHaveLength(0)
    expect(view.queryAllByText('Evaluasi Tahunan')).toHaveLength(0)
    expect(filters.queryByRole('button', { name: /Reset/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'laporan bulanan' } })
    expect(view.getAllByText('Laporan Bulanan')).not.toHaveLength(0)
    expect(view.queryAllByText('Rapat Khusus')).toHaveLength(0)
    fireEvent.click(filters.getByRole('button', { name: /Reset/ }))
    expect(view.getAllByText('Rapat Khusus')).not.toHaveLength(0)
  })

  it('requires a date for a one-time reminder and submits the selected calendar day', async () => {
    const { findByRole, getByRole, getByLabelText, createdPayloads } = renderReminders()
    fireEvent.click(await findByRole('button', { name: 'Buat Reminder' }))
    fireEvent.change(getByLabelText(/ID \(unik/), { target: { value: 'rapat_akhir' } })
    fireEvent.change(getByLabelText('Judul'), { target: { value: 'Rapat Akhir' } })
    fireEvent.change(getByLabelText('Tipe Jadwal'), { target: { value: 'once' } })
    const save = getByRole('button', { name: 'Simpan reminder' })
    fireEvent.click(save)
    expect(getByRole('alert').textContent).toContain('Masukkan tanggal')
    expect(createdPayloads).toHaveLength(0)

    fireEvent.click(getByLabelText(/Tanggal/))
    fireEvent.click(save)
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]).toMatchObject({
      scheduleType: 'once',
      onceDate: '2026-12-30',
      monthlyDayRule: null,
    })
  })

  it('displays once/weekly/monthly schedules and submits generic reminder config with neutral template', async () => {
    const { findAllByText, findByRole, findByLabelText, createdPayloads } = renderReminders()

    expect((await findAllByText('Sekali (2026-12-30)')).length).toBeGreaterThan(0)
    expect((await findAllByText('Bulanan (Hari kerja 1)')).length).toBeGreaterThan(0)
    expect((await findAllByText('Satu arah')).length).toBeGreaterThan(0)

    fireEvent.click(await findByRole('button', { name: /Buat Reminder/i }))

    const templateInput = (await findByLabelText(/Template pesan awal/i)) as HTMLTextAreaElement
    expect(templateInput.value.toLowerCase()).not.toContain('absen')
    expect(templateInput.value).not.toContain('Balas *1*')

    fireEvent.change(await findByLabelText(/ID \(unik/i), { target: { value: 'evaluasi_akhir' } })
    fireEvent.change(await findByLabelText(/^Judul$/i), { target: { value: 'Evaluasi Akhir Bulan' } })
    fireEvent.change(await findByLabelText(/Tipe Jadwal/i), { target: { value: 'monthly' } })
    fireEvent.change(await findByLabelText(/Aturan Hari Bulanan/i), {
      target: { value: 'last_workday' },
    })
    fireEvent.change(await findByLabelText(/Mode Konfirmasi/i), { target: { value: 'keyword' } })
    fireEvent.change(await findByLabelText(/Kata kunci konfirmasi/i), {
      target: { value: 'sudah, beres' },
    })
    fireEvent.change(await findByLabelText(/Strategi Follow-up/i), {
      target: { value: 'periodic' },
    })
    fireEvent.change(await findByLabelText(/Interval Periodik/i), { target: { value: '20' } })
    fireEvent.click(await findByLabelText(/Lewati hari libur/i))

    fireEvent.click(await findByRole('button', { name: /Simpan reminder/i }))

    await waitFor(() => expect(createdPayloads.length).toBe(1))
    expect(createdPayloads[0]).toMatchObject({
      id: 'evaluasi_akhir',
      title: 'Evaluasi Akhir Bulan',
      scheduleType: 'monthly',
      monthlyDayRule: 'last_workday',
      ackMode: 'keyword',
      ackKeywords: ['sudah', 'beres'],
      followupStrategy: 'periodic',
      followupIntervalMinutes: 20,
      respectHolidays: false,
    })
  })

  it('displays privacy-masked Personal reminders with owner, auto-paused badge, and aggregate delivery health', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.endsWith('/api/v1/auth/me')) return jsonResponse(ADMIN_ME)
        if (url.endsWith('/api/v1/status')) return jsonResponse(STATUS)
        if (url.endsWith('/api/v1/wa/qr')) return jsonResponse(WA_QR)
        if (url.endsWith('/api/v1/reminders')) {
          return jsonResponse({
            reminders: [
              {
                id: 'personal_628123456789_abcd',
                scope: 'personal',
                ownerPhone: '628123456789',
                ownerName: 'Andi Pegawai',
                title: '[Pengingat Pribadi — Konten Disamarkan]',
                time: '14:30',
                scheduleType: 'weekly',
                onceDate: null,
                monthlyDayRule: null,
                days: [1, 3],
                messageTemplate: '[Konten pengingat pribadi disamarkan demi privasi pegawai]',
                followupTemplate: null,
                confirmedTemplate: null,
                ackMode: 'any_reply',
                ackKeywords: null,
                followupStrategy: null,
                followupIntervalMinutes: null,
                followupIntervals: null,
                target: 'custom',
                maxFollowups: 2,
                respectHolidays: false,
                respectWorkingDays: false,
                respectMute: true,
                unansweredStreak: 3,
                autoPausedAt: '2026-12-20T05:00:00.000Z',
                isActive: false,
                deliverySummary: {
                  sent: 5,
                  failed: 0,
                  skipped: 1,
                  expired: 0,
                  completed: 2,
                },
              },
            ],
          })
        }
        return jsonResponse({ error: 'Not Found' }, 404)
      }),
    )

    const { findAllByText, findByRole } = renderWithRouter({
      initialEntries: ['/reminders'],
    })

    fireEvent.click(await findByRole('button', { name: 'Nonaktif' }))
    expect((await findAllByText('[Pengingat Pribadi — Konten Disamarkan]')).length).toBeGreaterThan(0)
    expect((await findAllByText('Pribadi')).length).toBeGreaterThan(0)
    expect((await findAllByText('Dijeda otomatis')).length).toBeGreaterThan(0)
    expect((await findAllByText(/Andi Pegawai/)).length).toBeGreaterThan(0)
    expect((await findAllByText(/Terkirim 5 · Selesai 2/)).length).toBeGreaterThan(0)
  })
})
