import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import type { Me } from '@new-reminder/shared'
import { api, fetchWaQr } from '../api'
import { queryKeys } from '../lib/query-keys'

export type WhatsAppStatusDetail = {
  whatsapp: string
  reconnectAttempts: number
  adminPhone: string | null
  pairing?: {
    enabled: boolean
    phone: string | null
    code: string | null
    generatedAt: string | null
  }
}

/** The signed-in account, or null without a session. Route guards read it too. */
export const meQuery = queryOptions({
  queryKey: queryKeys.me,
  queryFn: async () => {
    try {
      return await api<Me>('/api/v1/auth/me')
    } catch {
      return null
    }
  },
})

export function useMe() {
  return useQuery(meQuery)
}

export const ssoStatusQuery = queryOptions({
  queryKey: queryKeys.ssoStatus,
  queryFn: async () => {
    const res = await fetch('/api/v1/auth/sso/status', {
      credentials: 'include',
      // On failure the login page falls back to the password form.
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`SSO status ${res.status}`)
    return (await res.json()) as { enabled: boolean }
  },
  retry: false,
})

export function useSsoStatus(enabled = true) {
  return useQuery({ ...ssoStatusQuery, enabled })
}

export function useLogin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { email: string; password: string }) =>
      api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.me })
    },
  })
}

export function useWhatsAppStatus(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.status,
    enabled,
    refetchInterval: 30_000,
    queryFn: () => api<WhatsAppStatusDetail>('/api/v1/status'),
  })
}

export function useWaSessionStatus() {
  return useQuery({
    queryKey: ['status', 'wa-session'],
    queryFn: async () => {
      try {
        return await api<{ state: string }>('/api/v1/wa/status')
      } catch {
        return { state: 'unknown' }
      }
    },
    refetchInterval: 30_000,
  })
}

export function useWaQr() {
  return useQuery({
    queryKey: queryKeys.waQr,
    queryFn: fetchWaQr,
    refetchInterval: (query) =>
      query.state.data?.connected ? false : 4_000,
  })
}
