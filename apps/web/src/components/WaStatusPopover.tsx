import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { StatusBadge } from '@/components/ui/status-badge'
import { cn } from '@/lib/utils'
import { fadeIn } from '@/lib/motion'
import {
  Copy,
  MessageCircleMore,
  RefreshCcw,
  TriangleAlert,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { waStatusDotClass, waStatusTone } from '../lib/status-tone'
import { useWhatsAppStatus } from '../queries'

type WhatsAppStatus =
  'connected' | 'disconnected' | 'unreachable' | 'unknown' | null

function formatStatusTime(value: Date | null) {
  if (!value) return 'Belum pernah dicek'
  return value.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function getWhatsAppStatusMeta(status: WhatsAppStatus) {
  if (status === 'connected') {
    return {
      label: 'Tersambung',
      shortLabel: 'WA Aktif',
      description:
        'Worker web berhasil membaca koneksi WhatsApp dan bot sedang online.',
      tone: waStatusTone('connected'),
      dotClassName: waStatusDotClass('connected'),
      Icon: Wifi,
    }
  }

  if (status === 'disconnected') {
    return {
      label: 'Terputus',
      shortLabel: 'WA Off',
      description:
        'Server merespons, tetapi koneksi WhatsApp bot sedang tidak aktif atau logout.',
      tone: waStatusTone('disconnected'),
      dotClassName: waStatusDotClass('disconnected'),
      Icon: WifiOff,
    }
  }

  if (status === 'unreachable') {
    return {
      label: 'Tidak terjangkau',
      shortLabel: 'WA Gangguan',
      description:
        'Status WhatsApp tidak bisa dipastikan karena endpoint status gagal dihubungi.',
      tone: waStatusTone('unreachable'),
      dotClassName: waStatusDotClass('unreachable'),
      Icon: TriangleAlert,
    }
  }

  if (status === 'unknown') {
    return {
      label: 'Tidak diketahui',
      shortLabel: 'WA Unknown',
      description:
        'Worker merespons, tetapi format status WhatsApp belum dikenali.',
      tone: waStatusTone('unknown'),
      dotClassName: waStatusDotClass('unknown'),
      Icon: TriangleAlert,
    }
  }

  return {
    label: 'Memeriksa',
    shortLabel: 'WA…',
    description: 'Dashboard belum selesai memuat status WhatsApp terbaru.',
    tone: waStatusTone('checking'),
    dotClassName: waStatusDotClass('checking'),
    Icon: MessageCircleMore,
  }
}

export function WaStatusPopover() {
  const [waCodeCopied, setWaCodeCopied] = useState(false)
  const statusQuery = useWhatsAppStatus(true)
  const waDetail = statusQuery.data ?? {
    whatsapp: 'unreachable' as const,
    reconnectAttempts: 0,
    adminPhone: null,
    pairing: {
      enabled: false,
      phone: null,
      code: null,
      generatedAt: null,
    },
  }
  const waStatus = waDetail.whatsapp as WhatsAppStatus
  const waCheckedAt = statusQuery.dataUpdatedAt
    ? new Date(statusQuery.dataUpdatedAt)
    : null
  const waRefreshing = statusQuery.isFetching
  const pairingCode = waDetail.pairing?.code ?? null
  const waMeta = getWhatsAppStatusMeta(waStatus)

  const copyPairingCode = useCallback(async () => {
    if (!pairingCode) return
    try {
      await navigator.clipboard.writeText(pairingCode)
      setWaCodeCopied(true)
      window.setTimeout(() => setWaCodeCopied(false), 1500)
    } catch {
      setWaCodeCopied(false)
    }
  }, [pairingCode])

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Status WhatsApp: ${waMeta.label}`}
        >
          <span
            className={cn(
              'mr-2 inline-flex h-2 w-2 rounded-full transition-colors duration-200',
              waMeta.dotClassName,
              waRefreshing && 'motion-safe:animate-pulse',
            )}
          />
          {waRefreshing ? 'Memeriksa…' : waMeta.shortLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <StatusBadge variant={waMeta.tone}>{waMeta.label}</StatusBadge>
        <p className="text-sm text-muted-foreground">
          {waMeta.description}
        </p>
        <p className="text-xs text-muted-foreground">
          Terakhir dicek: {formatStatusTime(waCheckedAt)}
        </p>
        {pairingCode ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copyPairingCode()}
          >
            <Copy className="mr-2 h-4 w-4" />
            <span key={waCodeCopied ? 'copied' : 'idle'} className={fadeIn}>
              {waCodeCopied ? 'Tersalin' : 'Salin pairing code'}
            </span>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={waRefreshing}
          onClick={() => void statusQuery.refetch()}
        >
          <RefreshCcw
            className={cn('mr-2 h-4 w-4', waRefreshing && 'animate-spin')}
          />
          Cek ulang
        </Button>
      </PopoverContent>
    </Popover>
  )
}