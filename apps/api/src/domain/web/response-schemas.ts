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
    reminderPagi: { type: 'string' },
    reminderSore: { type: 'string' },
    hariKerja: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
    maxFollowups: { type: 'integer', minimum: 0 },
  },
  additionalProperties: false,
} as const;

export const teamResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    memberCount: { type: 'integer', minimum: 0 },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const teamMemberResponseSchema = {
  type: 'object',
  properties: {
    teamId: { type: 'string' },
    phone: { type: 'string' },
    name: { type: 'string' },
  },
  additionalProperties: false,
} as const;

export const reminderResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    time: { type: 'string' },
    days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
    messageTemplate: { type: 'string' },
    target: { type: 'string', enum: ['all_active', 'team', 'custom'] },
    teamId: nullableString,
    maxFollowups: { type: 'integer', minimum: 0 },
    isActive: { type: 'boolean' },
    participantCount: { type: 'integer', minimum: 0 },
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
    status: { type: 'string', enum: ['approved', 'pending', 'cancelled'] },
  },
  additionalProperties: false,
} as const;

export const notificationResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    phone: { type: 'string' },
    message: { type: 'string' },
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
    metadata: { type: 'object' },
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
