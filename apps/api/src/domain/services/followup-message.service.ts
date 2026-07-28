import { defaults } from '../config/defaults';
import type { AutoResendRecord } from '../db/types';

export function pickFollowupTemplate(count: number): string {
  if (count <= 2) return defaults.MESSAGES.FOLLOWUP_TIER1;
  if (count <= 5) return defaults.MESSAGES.FOLLOWUP_TIER2;
  return defaults.MESSAGES.FOLLOWUP_TIER3;
}

export function buildFollowupMessage(row: AutoResendRecord): string {
  const count = row.followup_count + 1;
  const template = pickFollowupTemplate(count);
  return template
    .replace(/\{count\}/g, String(count))
    .replace(/\{max\}/g, String(row.max_followups))
    .replace(/\{type\}/g, row.reminder_title ?? row.reminder_id ?? 'reminder')
    .replace(/\{name\}/g, row.name);
}
