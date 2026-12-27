const nullableString = { type: ['string', 'null'] } as const;

export const userResponseSchema = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', enum: ['user', 'admin'] },
    isActive: { type: 'boolean' },
    contactTrust: { type: 'string', enum: ['cold', 'verified'] },
    verifiedAt: nullableString,
    menaraPegawaiId: nullableString,
    reminderPagi: { type: 'string' },
    reminderSore: { type: 'string' },
    hariKerja: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
    maxFollowups: { type: 'integer', minimum: 0 },
  },
  additionalProperties: false,
} as const;

export const reminderResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    scope: { type: 'string', enum: ['organization', 'personal'] },
    ownerPhone: nullableString,
    ownerName: nullableString,
    title: { type: 'string' },
    time: { type: 'string' },
    scheduleType: { type: 'string', enum: ['once', 'weekly', 'monthly'] },
    onceDate: nullableString,
    monthlyDayRule: nullableString,
    days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
    messageTemplate: { type: 'string' },
    followupTemplate: nullableString,
    confirmedTemplate: nullableString,
    ackMode: { type: ['string', 'null'], enum: ['any_reply', 'keyword', 'none', null] },
    ackKeywords: { type: ['array', 'null'], items: { type: 'string' } },
    followupStrategy: { type: ['string', 'null'], enum: ['none', 'periodic', 'progressive', null] },
    followupIntervalMinutes: { type: ['integer', 'null'], minimum: 1 },
    followupIntervals: { type: ['array', 'null'], items: { type: 'integer', minimum: 1 } },
    target: { type: 'string', enum: ['all_active', 'custom'] },
    maxFollowups: { type: 'integer', minimum: 0 },
    respectHolidays: { type: 'boolean' },
    respectWorkingDays: { type: 'boolean' },
    respectMute: { type: 'boolean' },
    unansweredStreak: { type: 'integer', minimum: 0 },
    autoPausedAt: nullableString,
    isActive: { type: 'boolean' },
    participantCount: { type: 'integer', minimum: 0 },
    deliverySummary: {
      type: 'object',
      properties: {
        sent: { type: 'integer', minimum: 0 },
        failed: { type: 'integer', minimum: 0 },
        skipped: { type: 'integer', minimum: 0 },
        expired: { type: 'integer', minimum: 0 },
        completed: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

export const notificationResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    phone: { type: 'string' },
    message: { type: 'string' },
    topic: nullableString,
    status: { type: 'string', enum: ['QUEUED', 'SENT', 'FAILED', 'EXPIRED'] },
    lastError: nullableString,
    sentAt: nullableString,
    idempotencyKey: nullableString,
    callbackUrl: nullableString,
    callbackStatus: nullableString,
    callbackAttempts: { type: 'integer', minimum: 0 },
    callbackedAt: nullableString,
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const paginated = (itemSchema: object) => ({
  type: 'object',
  properties: {
    items: { type: 'array', items: itemSchema },
    nextCursor: { type: ['string', 'null'] },
  },
  additionalProperties: false,
});

// GET /api/v1/reminders/:id/participants — phones of custom-target reminder.
export const reminderParticipantsResponseSchema = {
  type: 'object',
  properties: {
    phones: { type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
} as const;
