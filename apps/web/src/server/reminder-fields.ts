import { z } from 'zod'
import {
  clockTime,
  flag,
  nullableText,
  nullableTextList,
  nullableWholeNumber,
  nullableWholeNumberList,
  text,
  weekdays,
  wholeNumber,
} from './body'

const MINUTES_PER_DAY = 1440

/** What a client may set on a reminder. The domain names a required field that is missing. */
export const reminderFields = z.object({
  id: text.optional(),
  title: text.optional(),
  time: clockTime.optional(),
  scheduleType: text.pipe(z.enum(['once', 'weekly', 'monthly'])).optional(),
  onceDate: nullableText.optional(),
  monthlyDayRule: nullableText.optional(),
  days: weekdays.optional(),
  messageTemplate: text.optional(),
  followupTemplate: nullableText.optional(),
  confirmedTemplate: nullableText.optional(),
  ackMode: nullableText.pipe(z.enum(['any_reply', 'keyword', 'none']).nullable()).optional(),
  ackKeywords: nullableTextList.optional(),
  followupStrategy: nullableText.pipe(z.enum(['none', 'periodic', 'progressive']).nullable()).optional(),
  followupIntervalMinutes: nullableWholeNumber(1, MINUTES_PER_DAY).optional(),
  followupIntervals: nullableWholeNumberList(1, MINUTES_PER_DAY).optional(),
  target: text.pipe(z.enum(['all_active', 'custom'])).optional(),
  maxFollowups: wholeNumber(0, 100).optional(),
  respectHolidays: flag.optional(),
  respectWorkingDays: flag.optional(),
  respectMute: flag.optional(),
  isActive: flag.optional(),
  botId: text.optional(),
})
