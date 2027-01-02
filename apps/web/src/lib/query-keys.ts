export const queryKeys = {
  me: ['auth', 'me'] as const,
  ssoStatus: ['auth', 'sso-status'] as const,
  status: ['status'] as const,
  waQr: ['status', 'wa-qr'] as const,
  waBots: ['wa', 'bots'] as const,
  waBotQr: (id: string) => ['wa', 'bots', id, 'qr'] as const,
  overview: ['overview'] as const,
  reachoutBlocks: ['ops', 'reachout-blocks'] as const,
  reminders: {
    all: ['reminders'] as const,
    detail: (id: string) => ['reminders', id] as const,
  },
  users: {
    all: ['users'] as const,
    search: (search: string) => ['users', search] as const,
    menaraAnomalies: (reason?: string) => ['users', 'menara-anomalies', reason ?? 'all'] as const,
    menaraPendingInviteCount: (botId?: string) =>
      ['users', 'menara-pending-invite-count', botId ?? 'default'] as const,
  },
  deliveries: (search: string) => ['deliveries', search] as const,
  schedule: ['schedule', 'today'] as const,
  holidays: ['holidays'] as const,
  leaves: ['leaves'] as const,
  auditLogs: ['audit-logs'] as const,
  apiKeys: ['api-keys'] as const,
  settings: ['settings'] as const,
} as const
