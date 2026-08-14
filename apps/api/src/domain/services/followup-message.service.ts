import { defaults } from '../config/defaults';
import type { AutoResendRecord } from '../db/types';

export function pickFollowupTemplate(count: number): string {
  if (count <= 2) return defaults.MESSAGES.FOLLOWUP_TIER1;
  if (count <= 5) return defaults.MESSAGES.FOLLOWUP_TIER2;
  return defaults.MESSAGES.FOLLOWUP_TIER3;
}

export function buildFollowupMessage(row: AutoResendRecord): string {
  const count = row.followupCount + 1;
  const template = pickFollowupTemplate(count);
  return template
    .replace(/\{count\}/g, String(count))
    .replace(/\{max\}/g, String(row.maxFollowups))
    .replace(/\{type\}/g, row.reminderTitle ?? row.reminderId ?? 'reminder')
    .replace(/\{name\}/g, row.name);
}
