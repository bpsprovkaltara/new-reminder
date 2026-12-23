import * as settingsRepo from '../../repositories/settings.repository';
import * as userRepo from '../../repositories/user.repository';
import {
  getCachedDefaultReminderPagi,
  getCachedDefaultReminderSore,
  setCachedDefaultReminderPagi,
  setCachedDefaultReminderSore,
} from './default-reminder-state';
import { p } from './prisma';

export async function getDefaultReminderPagi(): Promise<string> {
  const v = await settingsRepo.getSetting(p(), 'default_reminder_pagi');
  return v ?? getCachedDefaultReminderPagi();
}

export async function getDefaultReminderSore(): Promise<string> {
  const v = await settingsRepo.getSetting(p(), 'default_reminder_sore');
  return v ?? getCachedDefaultReminderSore();
}

export async function setDefaultReminderTime(
  type: import('../types').ReminderType,
  timeValue: string,
): Promise<import('../types').DefaultReminderResult> {
  const key = type === 'pagi' ? 'default_reminder_pagi' : 'default_reminder_sore';
  const oldDefault = type === 'pagi' ? await getDefaultReminderPagi() : await getDefaultReminderSore();
  await settingsRepo.upsertSetting(p(), key, timeValue);
  if (type === 'pagi') setCachedDefaultReminderPagi(timeValue);
  else setCachedDefaultReminderSore(timeValue);
  const updatedCount = await userRepo.updateDefaultReminderTimes(
    p(),
    type === 'pagi' ? 'pagi' : 'sore',
    timeValue,
  );
  const rid = type === 'pagi' ? 'absen_pagi' : 'absen_sore';
  await p().reminderDefinition.updateMany({
    where: { id: rid, deletedAt: null },
    data: { time: timeValue },
  });
  return {
    oldDefault,
    newDefault: timeValue,
    updatedCount,
  };
}
