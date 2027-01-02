import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import type { Delivery, Leave, MenaraAnomaly, User } from '@new-reminder/shared'
import { api } from '../api'
import { queryKeys } from '../lib/query-keys'

export function useOverview<T = unknown>() {
  return useQuery({ queryKey: queryKeys.overview, queryFn: () => api<T>('/api/v1/overview') })
}

export function useReachOutBlocks<T>() {
  return useQuery({
    queryKey: queryKeys.reachoutBlocks,
    queryFn: async () =>
      (await api<{ blocks?: T[] }>('/api/v1/ops/reachout-blocks')).blocks ?? [],
  })
}

export function useClearReachOutBlock(phone: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/ops/reachout-blocks/${encodeURIComponent(phone)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reachoutBlocks })
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
    },
  })
}

export function useDeliveryPages<T = Delivery>(search: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.deliveries(search),
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams(search)
      if (pageParam) qs.set('cursor', pageParam)
      return api<{ items?: T[]; nextCursor?: string | null }>(
        `/api/v1/deliveries?${qs}`,
      )
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  })
}

export function useUsers(search: string) {
  return useQuery({
    queryKey: queryKeys.users.search(search),
    queryFn: async () =>
      (await api<{ users?: User[] }>(`/api/v1/users?${search}`)).users ?? [],
  })
}

export function useCreateUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { phone: string; name: string; role: 'user' | 'admin' }) =>
      api('/api/v1/users', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export function useDeleteUser(phone: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/users/${encodeURIComponent(phone)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export function useUpdateUser(phone: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      api(`/api/v1/users/${encodeURIComponent(phone)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export function useBulkUsers() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (csv: string) =>
      api<{ ok?: boolean; summary?: unknown }>('/api/v1/users/bulk', {
        method: 'POST',
        body: JSON.stringify({ csv }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export type UserBulkAction = 'activate' | 'deactivate' | 'invite' | 'delete'

export type UserBulkActionResult = {
  succeeded: string[]
  skipped: Array<{ phone: string; reason: string }>
}

export function useUsersBulkAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { action: UserBulkAction; phones: string[]; botId?: string }) =>
      api<UserBulkActionResult>('/api/v1/users/bulk-action', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

/** year (YYYY) lists that whole year, past dates included; omitted lists upcoming holidays. */
export function useHolidays<T = unknown>(year?: string) {
  return useQuery({
    queryKey: [...queryKeys.holidays, year ?? 'upcoming'],
    queryFn: () =>
      api<T>(year ? `/api/v1/holidays?year=${year}` : '/api/v1/holidays?limit=60'),
  })
}

export function useCreateHoliday() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { date: string; name: string }) =>
      api('/api/v1/holidays', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.holidays })
    },
  })
}

export function useDeleteHoliday(date: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/holidays/${encodeURIComponent(date)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.holidays })
    },
  })
}

export function useApiKeys<T = unknown>() {
  return useQuery({
    queryKey: queryKeys.apiKeys,
    queryFn: () => api<T>('/api/v1/api-keys'),
  })
}

export function useCreateApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      name: string
      scopes: string[]
      appCode?: string | null
      appLabel?: string | null
      defaultCallbackUrl?: string | null
      botId?: string
      generateWebhookSecret?: boolean
    }) =>
      api<{
        id: string
        key: string
        webhookSecret?: string
      }>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys })
    },
  })
}

export function useUpdateApiKey(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      name?: string
      scopes?: string[]
      appCode?: string | null
      appLabel?: string | null
      defaultCallbackUrl?: string | null
      botId?: string
    }) =>
      api(`/api/v1/api-keys/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys })
    },
  })
}

export function useRotateApiKeyWebhookSecret(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ ok: boolean; id: string; webhookSecret: string; webhookSecretUpdatedAt: string }>(
        `/api/v1/api-keys/${encodeURIComponent(id)}/rotate-webhook-secret`,
        {
          method: 'POST',
          body: '{}',
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys })
    },
  })
}

export function useRevokeApiKey(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/api-keys/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys })
    },
  })
}

export function useLeaves<T = Leave>() {
  return useQuery({
    queryKey: queryKeys.leaves,
    queryFn: async () =>
      (await api<{ leaves?: T[] }>('/api/v1/leaves?take=100')).leaves ?? [],
  })
}

export function useCreateLeave() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      phone: string
      startDate: string
      endDate: string
      reason: string
    }) => api('/api/v1/leaves', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.leaves })
    },
  })
}

export function useCancelLeave(id: number | string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/leaves/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.leaves })
    },
  })
}

export function useSchedule<T = unknown>() {
  return useQuery({
    queryKey: queryKeys.schedule,
    queryFn: () => api<T>('/api/v1/schedule/today'),
  })
}

export function useAuditLogs<T = unknown>() {
  return useQuery({
    queryKey: queryKeys.auditLogs,
    queryFn: async () =>
      (await api<{ logs?: T[] }>('/api/v1/audit-logs')).logs ?? [],
  })
}

export type OperationalSettingsResponse = {
  settings: {
    'botHealth.reportMode': 'off' | 'daily' | 'interval_hours'
    'botHealth.reportTime': string
    'botHealth.reportIntervalHours': number
    'botHealth.minOutageMinutes': number
    'botHealth.failureAlertCooldownMinutes': number
    'externalSync.holidaySyncEnabled': boolean
    'externalSync.holidaySyncTime': string
    'externalSync.holidayApiUrl': string
    'externalSync.menaraAuthorityEnabled': boolean
    'externalSync.menaraSyncIntervalMinutes': number
    'personalReminders.enabled': boolean
    'personalReminders.maxActivePerUser': number
    'personalReminders.maxFollowups': number
    'personalReminders.unansweredAutoPauseThreshold': number
    'trustGate.vcardDisplayName': string
    'trustGate.vcardOrg': string
    'trustGate.coldContactFooter': string
    'gateway.notificationSlaMinutes': number
    'gateway.maxMessageLength': number
    'gateway.webhookMaxAttempts': number
    'antiBan.waveCapacity': number
    'antiBan.globalMinDelayMs': number
    'antiBan.globalMaxDelayMs': number
    'antiBan.perPhoneMinMs': number
    'antiBan.perPhoneJitterMs': number
    'antiBan.perPhoneTrustedMinMs': number
    'antiBan.perPhoneTrustedJitterMs': number
    'antiBan.blastMaxRecipients': number
    'antiBan.blastSkipColdContacts': boolean
    'antiBan.reachoutBlockTtlHours': number
    'schedules.muteApprovalPolicy': 'auto_approve' | 'admin_approval'
    'schedules.maxSelfServiceMuteDays': number
    'schedules.reminderSlaMinutes': number
    'schedules.defaultAckMode': 'any_reply' | 'keyword' | 'none'
    'schedules.defaultAckKeywords': string[]
    'schedules.defaultFollowupStrategy': 'none' | 'periodic' | 'progressive'
    'schedules.defaultFollowupIntervalMinutes': number
    'schedules.defaultFollowupIntervals': number[]
    'schedules.defaultMaxFollowups': number
    'schedules.defaultFollowupTemplate': string
    'schedules.defaultConfirmedTemplate': string
    [key: string]: unknown
  }
  secrets: Record<string, { configured: boolean; hint: string }>
  status: {
    menaraSyncConfigured: boolean
  }
  changedKeys?: string[]
}

export type MenaraAnomaliesResponse = {
  anomalies: MenaraAnomaly[]
  counts: {
    missingPhone: number
    phoneConflict: number
  }
}

export function useMenaraAnomalies(reason?: 'missingPhone' | 'phoneConflict') {
  return useQuery({
    queryKey: queryKeys.users.menaraAnomalies(reason),
    queryFn: () => {
      const qs = reason ? `?reason=${encodeURIComponent(reason)}` : ''
      return api<MenaraAnomaliesResponse>(`/api/v1/users/menara-anomalies${qs}`)
    },
  })
}

export function useMenaraPendingInviteCount(botId?: string) {
  return useQuery({
    queryKey: queryKeys.users.menaraPendingInviteCount(botId),
    queryFn: () => {
      const qs = botId ? `?botId=${encodeURIComponent(botId)}` : ''
      return api<{ count: number }>(`/api/v1/users/menara-pending-invite-count${qs}`)
    },
  })
}

export function useSyncMenaraNow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ ok: boolean; summary?: { mode: string; roster: number; counts?: Record<string, number> } }>(
        '/api/v1/menara/sync',
        { method: 'POST', body: '{}' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export function useSendActivationInvite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: string | { phone: string; botId?: string }) => {
      const phone = typeof input === 'string' ? input : input.phone
      const botId = typeof input === 'string' ? undefined : input.botId
      return api<{ ok: boolean; queued: boolean; phone: string }>(
        `/api/v1/users/${encodeURIComponent(phone)}/activation-invite`,
        { method: 'POST', body: JSON.stringify(botId ? { botId } : {}) },
      )
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all })
    },
  })
}

export function useOperationalSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api<OperationalSettingsResponse>('/api/v1/settings'),
  })
}

export function useUpdateOperationalSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (settings: Record<string, unknown>) =>
      api<OperationalSettingsResponse>('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify({ settings }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.settings, data)
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings })
    },
  })
}

export function useSyncHolidaysNow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ ok: boolean; count: number; years?: number[] }>('/api/v1/holidays/sync', {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.holidays })
    },
  })
}
