import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { listReachOutBlocks } from '@new-reminder/domain/infra/reachout-suppression'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const blockList = z.object({
  blocks: z.array(
    z.object({ phone: z.string(), ttlMs: z.number(), expiresAt: z.string().nullable() }),
  ),
})

export const Route = createFileRoute('/api/v1/ops/reachout-blocks')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.adminRead],
          handler: async () => {
            const blocks = await listReachOutBlocks()
            return filteredJson(blockList, {
              blocks: blocks.map(({ phone, ttlMs }) => ({
                phone,
                ttlMs,
                expiresAt: ttlMs > 0 ? new Date(Date.now() + ttlMs).toISOString() : null,
              })),
            })
          },
        },
        ANY: notFound,
      }),
  },
})
