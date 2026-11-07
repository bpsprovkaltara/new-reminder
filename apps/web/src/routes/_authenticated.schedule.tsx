import { createFileRoute } from '@tanstack/react-router'
import { useMemo } from 'react'
import { DataStatePanel } from '@/components/ui/data-state-panel'
import { PageHeader } from '@/components/ui/page-header'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/patterns/empty-state'
import { addDaysYmd, parseDaysJson, weekdayMakassar } from '../api'
import { DataTable } from '../components/data-table'
import type { DataTableColumn } from '../components/data-table'
import { RefreshButton } from '../components/RefreshButton'
import { useSchedule } from '../queries'

export const Route = createFileRoute('/_authenticated/schedule')({
  staticData: { label: 'Jadwal' },
  component: SchedulePage,
})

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

function SchedulePage() {
  const scheduleQuery = useSchedule<{ date?: string; reminders?: RemRow[] }>()
  const serverDate = scheduleQuery.data?.date ?? ''
  const reminders = scheduleQuery.data?.reminders ?? []
  const error = scheduleQuery.error?.message ?? null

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
        action={
          <RefreshButton
            onClick={() => void scheduleQuery.refetch()}
            busy={scheduleQuery.isFetching}
          />
        }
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