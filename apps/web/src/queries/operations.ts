import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import type { Delivery, Leave, Team, User } from '@new-reminder/shared'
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

export function useTeams() {
  return useQuery({
    queryKey: queryKeys.teams.all,
    queryFn: async () =>
      (await api<{ teams?: Team[] }>('/api/v1/teams')).teams ?? [],
  })
}

export function useTeamDetail<T = unknown>(id: string) {
  return useQuery({
    queryKey: queryKeys.teams.detail(id),
    queryFn: () => api<T>(`/api/v1/teams/${encodeURIComponent(id)}`),
  })
}

export function useCreateTeam() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      api('/api/v1/teams', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.all })
    },
  })
}

export function useDeleteTeam(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api(`/api/v1/teams/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.all })
    },
  })
}

export function useUpdateTeam(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string }) =>
      api(`/api/v1/teams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.detail(id) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.all })
    },
  })
}

export function useSaveTeamMembers(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (phones: string[]) =>
      api(`/api/v1/teams/${encodeURIComponent(id)}/members`, {
        method: 'PUT',
        body: JSON.stringify({ phones }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.detail(id) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.teams.all })
    },
  })
}

export function useHolidays<T = unknown>() {
  return useQuery({
    queryKey: queryKeys.holidays,
    queryFn: () => api<T>('/api/v1/holidays?limit=60'),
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
    mutationFn: (input: { name: string; scopes: string[] }) =>
      api<{ key: string }>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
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
