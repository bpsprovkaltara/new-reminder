import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  DataStatePanel,
  PageHeader,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
} from '@bpsprovkaltara/design-system'
import { addDaysYmd, api, parseDaysJson, weekdayMakassar } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'

type RemRow = {
  id: string
  title: string
  time: string
  days: string
  isActive: boolean
}

const SCHEDULE_COLUMNS: DataTableColumn<RemRow>[] = [
  {
    key: 'time',
    header: 'Jam',
    cell: (r) => r.time,
    className: 'whitespace-nowrap',
  },
  {
    key: 'id',
    header: 'ID',
    cell: (r) => r.id,
    className: 'font-mono text-xs',
  },
  { key: 'title', header: 'Judul', cell: (r) => r.title },
]

export function SchedulePage() {
  const [serverDate, setServerDate] = useState('')
  const [reminders, setReminders] = useState<RemRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ date?: string; reminders?: RemRow[] }>(
        '/api/v1/schedule/today',
      )
      setServerDate(res.date ?? '')
      setReminders(res.reminders ?? [])
    } catch (e) {
      setReminders([])
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const tomorrowYmd = serverDate ? addDaysYmd(serverDate, 1) : ''

  const { todayList, tomorrowList } = useMemo(() => {
    if (!serverDate)
      return { todayList: [] as RemRow[], tomorrowList: [] as RemRow[] }
    const todayD = weekdayMakassar(new Date(`${serverDate}T12:00:00+08:00`))
    const tomorrowD = weekdayMakassar(new Date(`${tomorrowYmd}T12:00:00+08:00`))
    const active = reminders.filter((r) => r.isActive)
    const forDay = (d: number) =>
      active
        .filter((r) => parseDaysJson(r.days).includes(d))
        .sort((a, b) => a.time.localeCompare(b.time))
    return { todayList: forDay(todayD), tomorrowList: forDay(tomorrowD) }
  }, [reminders, serverDate, tomorrowYmd])

  if (!serverDate && !error) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Jadwal (hari aktif)"
          description="Reminder yang aktif hari ini dan besok"
        />
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <DataStatePanel state="loading" title="">
                {null}
              </DataStatePanel>
            </CardContent>
          </Card>
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <DataStatePanel state="loading" title="">
                {null}
              </DataStatePanel>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>

  return (
    <div className="space-y-6">
      <PageHeader
        title="Jadwal (hari aktif)"
        description={`Server: ${serverDate} — besok: ${tomorrowYmd}`}
        action={<RefreshButton onClick={() => void load()} busy={busy} />}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Hari ini</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <DataTable<RemRow>
              dense
              columns={SCHEDULE_COLUMNS}
              rows={todayList}
              getRowKey={(r) => r.id}
              empty={<EmptyState title="Belum ada data." />}
            />
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Besok</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <DataTable<RemRow>
              dense
              columns={SCHEDULE_COLUMNS}
              rows={tomorrowList}
              getRowKey={(r) => r.id}
              empty={<EmptyState title="Belum ada data." />}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
