import { Button } from '@bpsprovkaltara/design-system'

type CursorProps = {
  mode: 'cursor'
  busy?: boolean
  hasMore: boolean
  onLoadMore: () => void
  showingCount: number
  loadLabel?: string
}

type IncrementalProps = {
  mode: 'incremental'
  busy?: boolean
  skip: number
  take: number
  currentCount: number
  onPrev: () => void
  onNext: () => void
  hasNextOverride?: boolean
}

export type IncrementalTablePagerProps = CursorProps | IncrementalProps

export function IncrementalTablePager(props: IncrementalTablePagerProps) {
  if (props.mode === 'cursor') {
    const { busy, hasMore, onLoadMore, showingCount, loadLabel } = props
    return (
      <div className="dt-pager">
        <span className="dt-pager__info">
          {showingCount > 0
            ? `Menampilkan ${showingCount} baris`
            : 'Tidak ada data'}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !hasMore}
          onClick={onLoadMore}
        >
          {loadLabel ?? 'Muat lebih banyak'}
        </Button>
      </div>
    )
  }

  const { busy, skip, take, currentCount, onPrev, onNext, hasNextOverride } =
    props
  const from = currentCount > 0 ? skip + 1 : 0
  const to = skip + currentCount
  const canPrev = skip > 0
  const canNext = hasNextOverride ?? currentCount >= take

  return (
    <div className="dt-pager">
      <span className="dt-pager__info">
        {currentCount > 0 ? `Menampilkan ${from}–${to}` : 'Tidak ada data'}
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !canPrev}
          onClick={onPrev}
        >
          ← Sebelumnya
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !canNext}
          onClick={onNext}
        >
          Berikutnya →
        </Button>
      </div>
    </div>
  )
}
