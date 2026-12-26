import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { EmptyState } from '@/components/patterns/empty-state'
import { fadeIn } from '@/lib/motion'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export type DataTableColumn<T> = {
  key: string
  header: ReactNode
  cell: (row: T, index: number) => ReactNode
  mobileLabel?: string
  className?: string
  headerClassName?: string
  hideOnMobile?: boolean
  align?: 'left' | 'right'
}

export type DataTableProps<T> = {
  columns: DataTableColumn<T>[]
  rows: T[]
  getRowKey: (row: T, index: number) => string
  loading?: boolean
  empty?: ReactNode
  rowActions?: (row: T, index: number) => ReactNode
  onRowClick?: (row: T) => void
  footer?: ReactNode
  dense?: boolean
  caption?: string
  selectedKeys?: ReadonlySet<string>
  onSelectedKeysChange?: (next: Set<string>) => void
  getRowLabel?: (row: T, index: number) => string
}

function joinClasses(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

function headerLabel(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return ''
}

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  loading,
  empty,
  rowActions,
  onRowClick,
  footer,
  dense,
  caption,
  selectedKeys,
  onSelectedKeysChange,
  getRowLabel,
}: DataTableProps<T>) {
  const cellPad = dense ? 'dt-cell--dense' : 'dt-cell'
  const isEmpty = !loading && rows.length === 0
  const isInitialLoading = loading && rows.length === 0
  const selectable = Boolean(selectedKeys && onSelectedKeysChange)
  const totalDesktopCols =
    columns.length + (rowActions ? 1 : 0) + (selectable ? 1 : 0)
  const pageKeys = rows.map((row, idx) => getRowKey(row, idx))
  const selectedCount = pageKeys.filter((key) => selectedKeys?.has(key)).length
  const allPageSelected = rows.length > 0 && selectedCount === rows.length
  const somePageSelected = selectedCount > 0 && !allPageSelected

  function setPageSelected(on: boolean) {
    if (!onSelectedKeysChange) return
    onSelectedKeysChange(on ? new Set(pageKeys) : new Set())
  }

  function setKeySelected(key: string, on: boolean) {
    if (!selectedKeys || !onSelectedKeysChange) return
    const next = new Set(selectedKeys)
    if (on) next.add(key)
    else next.delete(key)
    onSelectedKeysChange(next)
  }

  function rowLabel(row: T, idx: number) {
    return getRowLabel?.(row, idx) ?? getRowKey(row, idx)
  }

  const emptyNode = empty ?? <EmptyState title="Tidak ada data." />

  return (
    <div className="flex w-full flex-col">
      <div className="hidden md:block">
        <div className="overflow-x-auto">
          <Table>
            {caption ? <caption className="sr-only">{caption}</caption> : null}
            <TableHeader>
              <TableRow>
                {selectable ? (
                  <TableHead className="dt-header w-10">
                    <Checkbox
                      aria-label="Pilih semua di halaman ini"
                      checked={
                        allPageSelected
                          ? true
                          : somePageSelected
                            ? 'indeterminate'
                            : false
                      }
                      indeterminate={somePageSelected}
                      disabled={rows.length === 0}
                      onCheckedChange={(value) => setPageSelected(value === true)}
                    />
                  </TableHead>
                ) : null}
                {columns.map((col) => (
                  <TableHead
                    key={col.key}
                    className={joinClasses(
                      'dt-header',
                      col.align === 'right' ? 'text-right' : undefined,
                      col.headerClassName,
                    )}
                  >
                    {col.header}
                  </TableHead>
                ))}
                {rowActions ? (
                  <TableHead className="dt-header text-right">Aksi</TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isInitialLoading ? (
                <DesktopSkeletonRows cols={totalDesktopCols} dense={dense} />
              ) : isEmpty ? (
                <TableRow>
                  <TableCell colSpan={totalDesktopCols} className="py-10">
                    <div className={joinClasses('flex justify-center', fadeIn)}>
                      {emptyNode}
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row, idx) => {
                  const clickable = Boolean(onRowClick)
                  const key = getRowKey(row, idx)
                  return (
                    <TableRow
                      key={key}
                      className={joinClasses(
                        'dt-row',
                        clickable && 'dt-row--clickable',
                        // New keys (first load, filter, "load more") fade in;
                        // rows that stay keep their DOM and do not replay.
                        fadeIn,
                      )}
                      onClick={clickable ? () => onRowClick!(row) : undefined}
                    >
                      {selectable ? (
                        <TableCell className={cellPad}>
                          <div onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              aria-label={`Pilih ${rowLabel(row, idx)}`}
                              checked={selectedKeys?.has(key) ?? false}
                              onCheckedChange={(value) =>
                                setKeySelected(key, value === true)
                              }
                            />
                          </div>
                        </TableCell>
                      ) : null}
                      {columns.map((col) => (
                        <TableCell
                          key={col.key}
                          className={joinClasses(
                            cellPad,
                            col.align === 'right' ? 'text-right' : undefined,
                            col.className,
                          )}
                        >
                          {col.cell(row, idx)}
                        </TableCell>
                      ))}
                      {rowActions ? (
                        <TableCell
                          className={joinClasses(cellPad, 'text-right')}
                        >
                          <div
                            className="flex flex-wrap justify-end gap-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {rowActions(row, idx)}
                          </div>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="md:hidden">
        {selectable && !isInitialLoading && !isEmpty ? (
          <div className="flex items-center gap-2 px-3 pt-3">
            <Checkbox
              aria-label="Pilih semua di halaman ini"
              checked={
                allPageSelected
                  ? true
                  : somePageSelected
                    ? 'indeterminate'
                    : false
              }
              indeterminate={somePageSelected}
              onCheckedChange={(value) => setPageSelected(value === true)}
            />
          </div>
        ) : null}
        {isInitialLoading ? (
          <MobileSkeletonCards cols={columns.length} />
        ) : isEmpty ? (
          <div className={joinClasses('flex justify-center p-6', fadeIn)}>
            {emptyNode}
          </div>
        ) : (
          <ul className="space-y-2 p-3">
            {rows.map((row, idx) => {
              const clickable = Boolean(onRowClick)
              const key = getRowKey(row, idx)
              return (
                <li
                  key={key}
                  className={joinClasses(
                    'dt-card',
                    clickable && 'dt-row--clickable',
                    fadeIn,
                  )}
                  onClick={clickable ? () => onRowClick!(row) : undefined}
                >
                  {selectable ? (
                    <div
                      className="mb-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        aria-label={`Pilih ${rowLabel(row, idx)}`}
                        checked={selectedKeys?.has(key) ?? false}
                        onCheckedChange={(value) =>
                          setKeySelected(key, value === true)
                        }
                      />
                    </div>
                  ) : null}
                  <dl className="grid grid-cols-1 gap-y-1.5">
                    {columns
                      .filter((col) => !col.hideOnMobile)
                      .map((col) => (
                        <Fragment key={col.key}>
                          <div className="dt-card__row">
                            <dt className="dt-card__label">
                              {col.mobileLabel ?? headerLabel(col.header)}
                            </dt>
                            <dd
                              className={joinClasses(
                                'text-sm',
                                col.align === 'right'
                                  ? 'text-right'
                                  : undefined,
                                col.className,
                              )}
                            >
                              {col.cell(row, idx)}
                            </dd>
                          </div>
                        </Fragment>
                      ))}
                  </dl>
                  {rowActions ? (
                    <div
                      className="mt-2 flex flex-wrap justify-end gap-2 border-t pt-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {rowActions(row, idx)}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {footer ? <div className="dt-footer">{footer}</div> : null}
    </div>
  )
}

function DesktopSkeletonRows({
  cols,
  dense,
}: {
  cols: number
  dense?: boolean
}) {
  const cellPad = dense ? 'dt-cell--dense' : 'dt-cell'
  return (
    <>
      {Array.from({ length: 5 }).map((_, r) => (
        <TableRow key={r}>
          {Array.from({ length: cols }).map((__, c) => (
            <TableCell key={c} className={cellPad}>
              <Skeleton className="h-4 w-full" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  )
}

function MobileSkeletonCards({ cols }: { cols: number }) {
  return (
    <ul className="space-y-2 p-3">
      {Array.from({ length: 3 }).map((_, i) => (
        <li key={i} className="dt-card">
          <div className="space-y-2">
            {Array.from({ length: Math.min(cols, 4) }).map((__, j) => (
              <div
                key={j}
                className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3"
              >
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-4 w-full" />
              </div>
            ))}
          </div>
        </li>
      ))}
    </ul>
  )
}
