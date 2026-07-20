/** Shared in-memory defaults loaded on connect / updated by setDefaultReminderTime. */
let defaultReminderPagi = '07:25';
let defaultReminderSore = '16:05';

export function getCachedDefaultReminderPagi(): string {
  return defaultReminderPagi;
}

export function getCachedDefaultReminderSore(): string {
  return defaultReminderSore;
}

export function setCachedDefaultReminderPagi(value: string): void {
  defaultReminderPagi = value;
}

export function setCachedDefaultReminderSore(value: string): void {
  defaultReminderSore = value;
}
