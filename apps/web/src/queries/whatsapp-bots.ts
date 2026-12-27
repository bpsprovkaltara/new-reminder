import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  WhatsappBotListResponse,
  WhatsappBotSummary,
} from '@new-reminder/shared'
import { api } from '../api'
import type { WaQrData } from '../api'
import { queryKeys } from '../lib/query-keys'

export type WhatsappBotQrResponse = WaQrData & { botId: string }

export function useWhatsappBots(enabled = true) {
  return useQuery({
    queryKey: queryKeys.waBots,
    enabled,
    refetchInterval: 30_000,
    retry: false,
    queryFn: () => api<WhatsappBotListResponse>('/api/v1/wa/bots'),
  })
}

export function useCreateWhatsappBot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string }) =>
      api<{ bot: WhatsappBotSummary }>('/api/v1/wa/bots', {
        method: 'POST',
        body: JSON.stringify({ name: input.name }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBots })
    },
  })
}

export function useRenameWhatsappBot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      api<{ bot: WhatsappBotSummary }>(
        `/api/v1/wa/bots/${encodeURIComponent(input.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name: input.name }),
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBots })
      void queryClient.invalidateQueries({ queryKey: queryKeys.status })
      void queryClient.invalidateQueries({ queryKey: queryKeys.waQr })
    },
  })
}

export function useToggleWhatsappBot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      api<{ bot: WhatsappBotSummary }>(
        `/api/v1/wa/bots/${encodeURIComponent(input.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: input.enabled }),
        },
      ),
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBots })
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBotQr(input.id) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.status })
    },
  })
}

export function useWhatsappBotQr(botId: string | null) {
  return useQuery<WhatsappBotQrResponse>({
    queryKey: botId ? queryKeys.waBotQr(botId) : ['wa', 'bots', 'none', 'qr'],
    enabled: Boolean(botId),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.connected ? false : 4_000),
    queryFn: async ({ signal }) => {
      if (!botId) throw new Error('botId required')
      return api<WhatsappBotQrResponse>(
        `/api/v1/wa/bots/${encodeURIComponent(botId)}/qr`,
        { signal },
      )
    },
  })
}

export function useSetPrimaryWhatsappBot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (botId: string) =>
      api<{ primaryBotId: string; bot: WhatsappBotSummary }>('/api/v1/wa/primary', {
        method: 'PATCH',
        body: JSON.stringify({ botId }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBots })
      void queryClient.invalidateQueries({ queryKey: queryKeys.status })
      void queryClient.invalidateQueries({ queryKey: queryKeys.waQr })
      void queryClient.invalidateQueries({ queryKey: ['status', 'wa-session'] })
    },
  })
}

export function useReconnectWhatsappBot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      api<{ ok: true; botId: string }>(
        `/api/v1/wa/bots/${encodeURIComponent(id)}/reconnect`,
        {
          method: 'POST',
          body: '{}',
        },
      ),
    onSuccess: (_data, id) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBots })
      void queryClient.invalidateQueries({ queryKey: queryKeys.waBotQr(id) })
    },
  })
}
