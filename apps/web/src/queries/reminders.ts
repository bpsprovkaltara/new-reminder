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

export function useReminderDetail<T = unknown>(id: string) {
  return useQuery({
    queryKey: queryKeys.reminders.detail(id),
    queryFn: () => api<T>(`/api/v1/reminders/${encodeURIComponent(id)}`),
  })
}

function invalidateReminder(queryClient: ReturnType<typeof useQueryClient>, id: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.reminders.detail(id) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.reminders.all })
  void queryClient.invalidateQueries({ queryKey: queryKeys.overview })
}

export function useUpdateReminderDetail(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      api(`/api/v1/reminders/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateReminder(queryClient, id),
  })
}

export function useReminderParticipants(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (phones: string[]) =>
      api(`/api/v1/reminders/${encodeURIComponent(id)}/participants`, {
        method: 'POST',
        body: JSON.stringify({ phones }),
      }),
    onSuccess: () => invalidateReminder(queryClient, id),
  })
}

export function useRemoveReminderParticipant(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (phone: string) =>
      api(
        `/api/v1/reminders/${encodeURIComponent(id)}/participants/${encodeURIComponent(phone)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => invalidateReminder(queryClient, id),
  })
}

export function useTestReminder(id: string) {
  return useMutation({
    mutationFn: (phone: string) =>
      api<{ deliveryId?: string }>(`/api/v1/reminders/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        body: JSON.stringify({ phone }),
      }),
  })
}

export function useToggleReminderActive(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (isActive: boolean) =>
      api(`/api/v1/reminders/${encodeURIComponent(id)}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      }),
    onSuccess: () => invalidateReminder(queryClient, id),
  })
}

export function useDeleteReminderDetail(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api<{ softDeleted?: boolean }>(`/api/v1/reminders/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => invalidateReminder(queryClient, id),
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
      api<{ ok: true; id: string; revived?: boolean }>('/api/v1/reminders', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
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
