import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getCurrentDate } from '@new-reminder/domain/config/time'
import * as db from '@new-reminder/domain/db/database'
import { mapReminderOut } from '@new-reminder/domain/web/mappers'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'
import { reminder } from '#/server/response-schemas'

const schedule = z.object({ date: z.string(), reminders: z.array(reminder) })

export const Route = createFileRoute('/api/v1/schedule/today')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => {
            const [definitions, bots] = await Promise.all([
              db.listReminderDefinitions(false),
              db.listWhatsappBots().catch(() => []),
            ])
            const botNames = new Map(bots.map((bot) => [bot.id, bot.name]))
            return filteredJson(schedule, {
              date: getCurrentDate(),
              reminders: definitions.map((definition) =>
                mapReminderOut(definition, {
                  botName: definition.botId ? (botNames.get(definition.botId) ?? null) : null,
                }),
              ),
            })
          },
        },
        ANY: notFound,
      }),
  },
})
