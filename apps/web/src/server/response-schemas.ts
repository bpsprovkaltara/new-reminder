import { z } from 'zod'

// Response fields that more than one route returns.

export const reminder = z.object({
  id: z.string(),
  scope: z.enum(['organization', 'personal']).optional(),
  ownerPhone: z.string().nullish(),
  ownerName: z.string().nullish(),
  title: z.string(),
  time: z.string(),
  scheduleType: z.enum(['once', 'weekly', 'monthly']),
  onceDate: z.string().nullable(),
  monthlyDayRule: z.string().nullable(),
  days: z.array(z.number()),
  messageTemplate: z.string(),
  followupTemplate: z.string().nullable(),
  confirmedTemplate: z.string().nullable(),
  ackMode: z.enum(['any_reply', 'keyword', 'none']).nullable(),
  ackKeywords: z.array(z.string()).nullable(),
  followupStrategy: z.enum(['none', 'periodic', 'progressive']).nullable(),
  followupIntervalMinutes: z.number().nullable(),
  followupIntervals: z.array(z.number()).nullable(),
  target: z.enum(['all_active', 'custom']),
  maxFollowups: z.number(),
  respectHolidays: z.boolean(),
  respectWorkingDays: z.boolean(),
  respectMute: z.boolean(),
  unansweredStreak: z.number().optional(),
  autoPausedAt: z.string().nullish(),
  isActive: z.boolean(),
  participantCount: z.number().optional(),
  deliverySummary: z
    .object({
      sent: z.number(),
      failed: z.number(),
      skipped: z.number(),
      expired: z.number(),
      completed: z.number(),
    })
    .optional(),
})
