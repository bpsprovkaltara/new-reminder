import type { ReactNode } from 'react'
import { cn } from '@bpsprovkaltara/design-system'

type InlineFormat = {
  marker: string
  render: (children: ReactNode[], key: string) => ReactNode
}

const INLINE_FORMATS: InlineFormat[] = [
  {
    marker: '```',
    render: (children, key) => (
      <code
        key={key}
        className="rounded bg-background/80 px-1 py-0.5 font-mono text-[0.95em]"
      >
        {children}
      </code>
    ),
  },
  {
    marker: '*',
    render: (children, key) => <strong key={key}>{children}</strong>,
  },
  { marker: '_', render: (children, key) => <em key={key}>{children}</em> },
  {
    marker: '~',
    render: (children, key) => (
      <span key={key} className="line-through">
        {children}
      </span>
    ),
  },
]

function findNextFormat(text: string, formats: InlineFormat[]) {
  let next: { format: InlineFormat; start: number; end: number } | null = null

  for (const format of formats) {
    const start = text.indexOf(format.marker)
    if (start === -1) continue

    const end = text.indexOf(format.marker, start + format.marker.length)
    if (end === -1) continue

    if (
      !next ||
      start < next.start ||
      (start === next.start && format.marker.length > next.format.marker.length)
    ) {
      next = { format, start, end }
    }
  }

  return next
}

function renderWhatsAppInline(
  text: string,
  formats = INLINE_FORMATS,
  keyPrefix = 'wa',
): ReactNode[] {
  const nodes: ReactNode[] = []
  let rest = text
  let index = 0

  while (rest.length > 0) {
    const next = findNextFormat(rest, formats)
    if (!next) {
      nodes.push(rest)
      break
    }

    if (next.start > 0) {
      nodes.push(rest.slice(0, next.start))
    }

    const markerLength = next.format.marker.length
    const rawContent = rest.slice(next.start + markerLength, next.end)
    const children =
      next.format.marker === '```'
        ? [rawContent]
        : renderWhatsAppInline(rawContent, formats, `${keyPrefix}-${index}`)
    nodes.push(next.format.render(children, `${keyPrefix}-${index}`))

    rest = rest.slice(next.end + markerLength)
    index += 1
  }

  return nodes
}

export function WhatsAppMessagePreview({
  text,
  className,
}: {
  text: string
  className?: string
}) {
  return (
    <div
      className={cn(
        'whitespace-pre-wrap rounded-md bg-muted p-3 text-sm leading-relaxed',
        className,
      )}
    >
      {renderWhatsAppInline(text)}
    </div>
  )
}
