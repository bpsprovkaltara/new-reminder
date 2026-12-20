const nullableString = { type: ['string', 'null'] } as const;

export const mutationResponseSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    id: { type: ['string', 'number'] },
  },
  additionalProperties: false,
} as const;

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

export const deliveryResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    phone: { type: 'string' },
    date: { type: 'string' },
    reminderId: { type: 'string' },
    kind: { type: 'string', enum: ['INITIAL', 'FOLLOWUP'] },
    followupSeq: { type: ['integer', 'null'] },
    slotTime: { type: 'string' },
    status: { type: 'string', enum: ['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED'] },
    bullJobId: nullableString,
    lastError: nullableString,
    skipReason: nullableString,
    sentAt: nullableString,
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const leaveResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    phone: { type: 'string' },
    startDate: { type: 'string' },
    endDate: { type: 'string' },
    reason: { type: 'string' },
    status: { type: 'string', enum: ['approved', 'pending', 'cancelled', 'rejected'] },
    source: { type: 'string', enum: ['self_service', 'menara_sync', 'admin'] },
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

export const meResponseSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['admin', 'apiKey'] },
    id: { type: 'string' },
    email: { type: 'string' },
    keyId: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const apiKeyResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    keyPrefix: { type: 'string' },
    scopes: { type: 'array', items: { type: 'string' } },
    appCode: nullableString,
    appLabel: nullableString,
    defaultCallbackUrl: nullableString,
    hasWebhookSecret: { type: 'boolean' },
    webhookSecretUpdatedAt: nullableString,
    createdAt: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const auditLogResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    actorAdminId: nullableString,
    actorApiKeyId: nullableString,
    action: { type: 'string' },
    targetType: { type: 'string' },
    targetId: nullableString,
    // metadata is opaque JSON (Prisma.Json). `additionalProperties: true` lets
    // fast-json-stringify serialize arbitrary keys verbatim — declaring only
    // `type: 'object'` would strip unknown keys (we discovered this live when
    // the /audit-logs route first attached this schema as a response contract).
    metadata: { type: ['object', 'null'], additionalProperties: true },
    createdAt: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const holidayResponseSchema = {
  type: 'object',
  properties: {
    date: { type: 'string' },
    name: { type: 'string' },
    isNational: { type: 'boolean' },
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

// GET /api/v1/schedule/today — wraps an array of reminders for today's slots.
export const scheduleTodayResponseSchema = {
  type: 'object',
  properties: {
    date: { type: 'string' },
    reminders: { type: 'array', items: reminderResponseSchema },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/audit-logs — admin-only. The route-fed prisma rows are mapped
// through mapAuditLogOut so createdAt is an ISO string before serialization.
export const auditLogsResponseSchema = {
  type: 'object',
  properties: {
    logs: { type: 'array', items: auditLogResponseSchema },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/ops/reachout-blocks — admin-only Redis-backed suppression list.
export const reachOutBlockResponseSchema = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    ttlMs: { type: 'integer' },
    expiresAt: { type: ['string', 'null'] },
  },
  additionalProperties: false,
} as const;

export const reachOutBlocksResponseSchema = {
  type: 'object',
  properties: {
    blocks: { type: 'array', items: reachOutBlockResponseSchema },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/overview — composite dashboard snapshot. All nested objects
// declare additionalProperties:false so any newly-added field upstream is
// stripped at the wire boundary rather than leaked to the dashboard client.
export const overviewResponseSchema = {
  type: 'object',
  properties: {
    date: { type: 'string' },
    stats: {
      type: 'object',
      properties: {
        totalUsers: { type: 'integer', minimum: 0 },
        activeUsers: { type: 'integer', minimum: 0 },
        onLeaveToday: { type: 'integer', minimum: 0 },
        completionSummary: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              reminderId: { type: 'string' },
              title: { type: 'string' },
              count: { type: 'integer', minimum: 0 },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    activeReminders: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          time: { type: 'string' },
          target: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    inactiveReminderCount: { type: 'integer', minimum: 0 },
    totalReminders: { type: 'integer', minimum: 0 },
    deliveryCounts: {
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0 },
    },
    recentFailures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          phone: { type: 'string' },
          date: { type: 'string' },
          reminderId: { type: 'string' },
          status: { type: 'string' },
          lastError: nullableString,
          skipReason: nullableString,
          updatedAt: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    blastStats: {
      type: 'object',
      additionalProperties: { type: 'number' },
    },
    ops: {
      type: 'object',
      properties: {
        reachoutBlockedCount: { type: 'integer', minimum: 0 },
        reachoutRestrictedToday: { type: 'integer', minimum: 0 },
        outboundQueueDepth: { type: 'integer', minimum: 0 },
        queueRead: { type: 'string', enum: ['ok', 'unknown'] },
        queueCounts: {
          type: 'object',
          properties: {
            waiting: { type: 'integer', minimum: 0 },
            active: { type: 'integer', minimum: 0 },
            delayed: { type: 'integer', minimum: 0 },
            failed: { type: 'integer', minimum: 0 },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/ops/queues — per-queue job health plus today's status breakdown
// for reminders and notifications. A failed Redis read for any queue is
// reported as `status: 'unknown'`, never a silent empty queue.
const queueHealthSchema = {
  type: 'object',
  oneOf: [
    {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok'] },
        waiting: { type: 'integer', minimum: 0 },
        active: { type: 'integer', minimum: 0 },
        delayed: { type: 'integer', minimum: 0 },
        failed: { type: 'integer', minimum: 0 },
        paused: { type: 'integer', minimum: 0 },
        oldestWaitingAgeMs: { type: ['integer', 'null'], minimum: 0 },
      },
      required: ['status', 'waiting', 'active', 'delayed', 'failed', 'paused', 'oldestWaitingAgeMs'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { status: { type: 'string', enum: ['unknown'] } },
      required: ['status'],
      additionalProperties: false,
    },
  ],
} as const;

export const opsQueuesResponseSchema = {
  type: 'object',
  properties: {
    queues: {
      type: 'object',
      properties: {
        reminderOutbound: queueHealthSchema,
        notificationOutbound: queueHealthSchema,
        notificationWebhook: queueHealthSchema,
      },
      required: ['reminderOutbound', 'notificationOutbound', 'notificationWebhook'],
      additionalProperties: false,
    },
    notificationStatusCountsToday: {
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0 },
    },
    recentNotificationFailures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          phone: { type: 'string' },
          status: { type: 'string' },
          callbackStatus: nullableString,
          callbackAttempts: { type: 'integer', minimum: 0 },
          lastError: nullableString,
          updatedAt: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/status — worker health summary (whatsapp, pairing). The route
// always returns 200 and uses 'unreachable' as the sentinel on fetch failure.
export const statusResponseSchema = {
  type: 'object',
  properties: {
    whatsapp: { type: 'string' },
    reconnectAttempts: { type: 'integer', minimum: 0 },
    adminPhone: { type: ['string', 'null'] },
    pairing: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        phone: { type: ['string', 'null'] },
        code: { type: ['string', 'null'] },
        generatedAt: { type: ['string', 'null'] },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

// GET /api/v1/reminders/:id/participants — phones of custom-target reminder.
export const reminderParticipantsResponseSchema = {
  type: 'object',
  properties: {
    phones: { type: 'array', items: { type: 'string' } },
  },
  additionalProperties: false,
} as const;
