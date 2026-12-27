const nullableString = { type: ['string', 'null'] } as const;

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
