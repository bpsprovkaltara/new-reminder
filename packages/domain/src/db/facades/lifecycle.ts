import { env } from '../../config/env';
import { getPrisma, disconnectPrisma } from '../../infra/prisma';
import * as settingsRepo from '../../repositories/settings.repository';
import {
  getCachedDefaultReminderPagi,
  getCachedDefaultReminderSore,
  setCachedDefaultReminderPagi,
  setCachedDefaultReminderSore,
} from './default-reminder-state';
import { p } from './prisma';

export async function connect(): Promise<void> {
  if (!env.DATABASE_URL?.trim()) {
    throw new Error('DATABASE_URL is required');
  }
  await getPrisma().$connect();
  setCachedDefaultReminderPagi(
    (await settingsRepo.getSetting(p(), 'default_reminder_pagi')) ?? getCachedDefaultReminderPagi(),
  );
  setCachedDefaultReminderSore(
    (await settingsRepo.getSetting(p(), 'default_reminder_sore')) ?? getCachedDefaultReminderSore(),
  );
}

export async function close(): Promise<void> {
  await disconnectPrisma();
}
