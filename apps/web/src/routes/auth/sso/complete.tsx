import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import {
  internalPath,
  parseSsoError,
  sanitizeRequestId,
} from '@new-reminder/shared'
import type { Me } from '@new-reminder/shared'
import { Button } from '@/components/ui/button'
import { api } from '../../../api'
import { ReminderPhone } from '../../../components/PublicArt'
import { PublicBrand } from '../../../components/PublicBrand'
import { reportSsoResult } from '../../../lib/sso-handshake'

const searchString = z
  .union([z.string(), z.number()])
  .transform(String)
  .optional()
  .catch(undefined)

const completeSearchSchema = z.object({
  rid: searchString,
  next: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/auth/sso/complete')({
  head: () => ({ meta: [{ title: 'Menyelesaikan masuk · New Reminders' }] }),
  validateSearch: (search) => completeSearchSchema.parse(search),
  component: SsoCompletePage,
})

function SsoCompletePage() {
  const { rid, next, error } = Route.useSearch()
  const requestId = sanitizeRequestId(rid)
  const safeNext = internalPath(next)
  const errorCode = error ? (parseSsoError(error) ?? 'sso_denied') : null
  const target = errorCode
    ? `/login?${new URLSearchParams({ sso_error: errorCode, next: safeNext })}`
    : safeNext

  const [stillOpen, setStillOpen] = useState(false)

  useEffect(() => {
    if (!requestId) {
      window.location.replace(target)
      return
    }

    const controller = new AbortController()
    let stopHandshake: (() => void) | undefined

    void (async () => {
      if (!errorCode) {
        let me: Me | null = null
        try {
          me = await api<Me>('/api/v1/auth/me', { signal: controller.signal })
        } catch {
          me = null
        }
        if (controller.signal.aborted) return
        // Without a verified admin session on the server, never broadcast ok: true.
        if (me?.kind !== 'admin') {
          window.location.replace(target)
          return
        }
      }

      if (controller.signal.aborted) return
      stopHandshake = reportSsoResult(
        { requestId, next: safeNext, error: errorCode },
        {
          ack: () => window.close(),
          stillOpen: () => setStillOpen(true),
          noAck: () => window.location.replace(target),
        },
      )
    })()

    return () => {
      controller.abort()
      stopHandshake?.()
    }
  }, [requestId, safeNext, target, errorCode])

  return (
    <div className="public-page public-login">
      <header>
        <PublicBrand />
        <ReminderPhone className="public-art" />
      </header>
      <main>
        <section
          className="public-login__panel"
          role="status"
          aria-live="polite"
        >
          {stillOpen ? (
            <>
              <h1>{errorCode ? 'Belum berhasil masuk' : 'Berhasil masuk'}</h1>
              <p>
                {errorCode
                  ? 'Penjelasannya ada di tab utama Anda. Anda dapat menutup tab ini.'
                  : 'Berhasil masuk — aplikasi sudah terbuka di tab utama Anda. Anda dapat menutup tab ini.'}
              </p>
              <Button asChild variant="outline">
                <a href={target}>
                  {errorCode ? 'Kembali ke halaman masuk' : 'Buka di tab ini'}
                </a>
              </Button>
            </>
          ) : (
            <h1>Menyelesaikan proses masuk…</h1>
          )}
        </section>
      </main>
    </div>
  )
}
