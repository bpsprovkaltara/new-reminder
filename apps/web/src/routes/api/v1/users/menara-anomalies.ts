import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { listMenaraAnomalies } from '@new-reminder/domain/services/menara-sync.service'
import { access, notFound } from '#/server/access'
import { queryOf } from '#/server/query'
import { filteredJson } from '#/server/response'

const anomalyList = z.object({
  anomalies: z.array(
    z.object({
      id: z.string(),
      nip: z.string(),
      namaLengkap: z.string(),
      unitKerja: z.string().nullable(),
      status: z.string(),
      nomorHp: z.string().nullable(),
      reason: z.enum(['missingPhone', 'phoneConflict']),
      conflictUserPhone: z.string().nullable(),
      conflictMenaraPegawaiId: z.string().nullable(),
    }),
  ),
  counts: z.object({ missingPhone: z.number(), phoneConflict: z.number() }),
})

export const Route = createFileRoute('/api/v1/users/menara-anomalies')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { reason } = queryOf(request)
            const known = reason === 'missingPhone' || reason === 'phoneConflict' ? reason : undefined
            return filteredJson(anomalyList, await listMenaraAnomalies(known))
          },
        },
        ANY: notFound,
      }),
  },
})
