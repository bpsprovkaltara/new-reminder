import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { HttpError, jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { flag, isoDate, parseBody, text } from '#/server/body'
import { queryOf, rowLimit } from '#/server/query'
import { filteredJson } from '#/server/response'

const holidayList = z.object({
  holidays: z.array(z.object({ date: z.string(), name: z.string() })),
  counts: z.object({ national: z.number(), manual: z.number() }),
})

const newHoliday = z.object({
  date: isoDate.optional(),
  name: text.optional(),
  isNational: flag.optional(),
})

export const Route = createFileRoute('/api/v1/holidays')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { year, limit } = queryOf(request)
            if (year !== undefined && !/^\d{4}$/.test(year)) throw new HttpError(400, 'validation_error')
            // year: the whole year, past dates included; otherwise upcoming only.
            const holidays = year
              ? await db.listHolidaysInYear(year)
              : await db.getUpcomingHolidays(rowLimit(limit, 30, 100))
            return filteredJson(holidayList, { holidays, counts: await db.countHolidays() })
          },
        },
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, context: { admin } }) => {
            const { date, name: rawName, isNational = false } = await parseBody(request, newHoliday)
            const name = rawName?.trim()
            if (!date || !name) throw new HttpError(400, 'date_and_name_required')
            await db.addHoliday(date, name, isNational)
            await db.writeAdminAudit({
              actorAdminId: admin.adminId,
              action: 'holiday_upsert',
              targetType: 'holiday',
              targetId: date,
              metadata: { name, isNational },
            })
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
