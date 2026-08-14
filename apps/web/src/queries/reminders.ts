import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  Reminder,
  ReminderCreateInput,
  ReminderPatchInput,
} from '@new-reminder/shared'
import { api } from '../api'
import { queryKeys } from '../lib/query-keys'

export function useReminders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.reminders.all,
    enabled,
    queryFn: async () =>
      (await api<{ reminders?: Reminder[] }>('/api/v1/reminders')).reminders ?? [],
  })
}

function invalidateReminders(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.reminders.all })
  void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
}

export function useCreateReminder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: ReminderCreateInput) =>
      api('/api/v1/reminders', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => invalidateReminders(queryClient),
  })
}

export function useUpdateReminder(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: ReminderPatchInput) =>
      api(`/api/v1/reminders/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders.detail(id) })
      invalidateReminders(queryClient)
    },
  })
}

export function useDeleteReminder(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ softDeleted?: boolean }>(
        `/api/v1/reminders/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders.detail(id) })
      invalidateReminders(queryClient)
    },
  })
}
