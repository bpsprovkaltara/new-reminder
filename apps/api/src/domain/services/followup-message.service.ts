import { defaults } from '../config/defaults';
import type { AutoResendRecord } from '../db/types';
import { renderReminderTemplate } from './reminder-schedule.service';

export function pickFollowupTemplate(count: number): string {
  if (count <= 2) return defaults.MESSAGES.FOLLOWUP_TIER1;
  if (count <= 5) return defaults.MESSAGES.FOLLOWUP_TIER2;
  return defaults.MESSAGES.FOLLOWUP_TIER3;
}

export function buildFollowupMessage(
  row: AutoResendRecord,
  opts?: { template?: string | null },
): string {
  const count = row.followupCount + 1;
  const template = opts?.template?.trim() || pickFollowupTemplate(count);
  return renderReminderTemplate(template, {
    count,
    max: row.maxFollowups,
    title: row.reminderTitle ?? row.reminderId ?? 'reminder',
    name: row.name,
  });
}
