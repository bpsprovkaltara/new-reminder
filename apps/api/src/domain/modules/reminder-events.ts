const reminderSentCallbacks = new Set<(phone: string, reminderId: string) => void>();

export function onReminderSent(callback: (phone: string, reminderId: string) => void): () => void {
  reminderSentCallbacks.add(callback);
  return () => reminderSentCallbacks.delete(callback);
}

export function emitReminderSent(phone: string, reminderId: string): void {
  for (const callback of reminderSentCallbacks) {
    callback(phone, reminderId);
  }
}
