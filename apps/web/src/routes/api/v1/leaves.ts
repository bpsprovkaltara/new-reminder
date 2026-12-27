import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { stopFollowups } from '@new-reminder/domain/modules/reminder-delivery/index'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { isoDate, parseBody, text } from '#/server/body'
import { queryOf, rowLimit } from '#/server/query'
import { filteredJson } from '#/server/response'

const leaveList = z.object({
  leaves: z.array(
    z.object({
      id: z.number(),
      phone: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      reason: z.string(),
      status: z.string(),
      source: z.string(),
    }),
  ),
})

const newLeave = z.object({
  phone: text.optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  reason: text.optional(),
})

export const Route = createFileRoute('/api/v1/leaves')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { phone, take } = queryOf(request)
            const leaves = phone?.trim()
              ? await db.getAllLeaves(phone.trim())
              : await db.listRecentLeaves(rowLimit(take, 50, 200))
            return filteredJson(leaveList, { leaves })
          },
        },
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const body = await parseBody(request, newLeave)
            const { startDate, endDate } = body
            const phone = body.phone?.trim()
            if (!phone || !startDate || !endDate) throw new HttpError(400, 'phone_start_end_required')
            if (endDate < startDate) throw new HttpError(400, 'invalid_date_range')
            if (!(await db.getUser(phone))) throw new HttpError(400, 'unknown_user')
            const overlap = await db.findOverlappingLeave(phone, startDate, endDate)
            if (overlap) return jsonResponse({ error: 'overlap', leave: overlap }, { status: 409 })
            const reason = body.reason?.trim() || 'Cuti'
            const id = await db.addLeaveRequest(phone, startDate, endDate, reason, 'approved', 'admin')
            await stopFollowups('on_leave', { phone, from: startDate, to: endDate })
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'leave_create',
              targetType: 'leave',
              targetId: String(id),
              metadata: { phone, startDate, endDate },
            })
            return jsonResponse({ ok: true, id })
          },
        },
        ANY: notFound,
      }),
  },
})
