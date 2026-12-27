import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  WhatsappBotListResponse,
  WhatsappBotSummary,
} from '@new-reminder/shared'
import { api } from '../api'
import { queryKeys } from '../lib/query-keys'

export function useWhatsappBots(enabled = true) {
  return useQuery({
    queryKey: queryKeys.waBots,
    enabled,
    refetchInterval: 30_000,
    retry: false,
    queryFn: () => api<WhatsappBotListResponse>('/api/v1/wa/bots'),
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
