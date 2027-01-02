import * as userRepo from '../../repositories/user.repository';
import { p } from './prisma';

export async function getUser(phone: string) {
  return userRepo.findUserByPhone(p(), phone);
}

export async function upsertUser(
  phone: string,
  name: string,
  role: import('../types').Role = 'user',
): Promise<void> {
  await userRepo.upsertUserRow(p(), phone, name, role);
}

export async function updateUserSetting(
  phone: string,
  field:
    | 'reminderPagi'
    | 'reminderSore'
    | 'hariKerja'
    | 'maxFollowups'
    | 'isActive',
  value: string | number | boolean,
): Promise<void> {
  const map = {
    reminderPagi: 'reminderPagi',
    reminderSore: 'reminderSore',
    hariKerja: 'hariKerja',
    maxFollowups: 'maxFollowups',
    isActive: 'isActive',
  } as const;
  const prismaField = map[field];
  let v: string | number | boolean | object = value;
  if (field === 'hariKerja' && typeof value === 'string') {
    try {
      v = JSON.parse(value) as object;
    } catch {
      v = value;
    }
  }
  await userRepo.updateUserField(p(), phone, prismaField, v);
}

export async function removeUser(phone: string): Promise<boolean> {
  return userRepo.deleteUserCascade(p(), phone);
}

export async function promoteUserToVerified(phone: string, botId?: string): Promise<boolean> {
  return userRepo.promoteUserToVerified(p(), phone, botId);
}

export async function getUserBotTrust(phone: string, botId?: string) {
  return userRepo.getUserBotTrust(p(), phone, botId);
}

export async function isUserVerifiedForBot(phone: string, botId?: string): Promise<boolean> {
  return userRepo.isUserVerifiedForBot(p(), phone, botId);
}

export async function listVerifiedPhonesForBot(botId: string, phones?: string[]): Promise<Set<string>> {
  return userRepo.listVerifiedPhonesForBot(p(), botId, phones);
}

export async function upsertUserKeepRole(phone: string, name: string): Promise<void> {
  await userRepo.upsertUserKeepRole(p(), phone, name);
}

export async function bulkUpsertUsers(
  rows: Array<{ phone: string; name: string }>,
): Promise<{
  inserted: number;
  updated: number;
  errors: Array<{ phone: string; reason: string }>;
}> {
  let inserted = 0;
  let updated = 0;
  const errors: Array<{ phone: string; reason: string }> = [];
  const prisma = p();
  for (const row of rows) {
    try {
      const existing = await prisma.user.findUnique({
        where: { phone: row.phone },
        select: { phone: true, name: true, menaraPegawaiId: true },
      });
      if (existing?.menaraPegawaiId && existing.name !== row.name) {
        errors.push({ phone: row.phone, reason: 'menara_managed_user' });
        continue;
      }
      // The CSV only carries phone and name; an existing admin keeps its role.
      await userRepo.upsertUserKeepRole(prisma, row.phone, row.name);
      if (existing) updated += 1;
      else inserted += 1;
    } catch (e) {
      errors.push({
        phone: row.phone,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return { inserted, updated, errors };
}

export async function getAllUsers() {
  return userRepo.listAllUsers(p());
}

export async function listActiveVerifiedUsers() {
  return userRepo.listActiveVerifiedUsers(p());
}

export async function listActiveVerifiedUsersForBot(botId?: string) {
  return userRepo.listActiveVerifiedUsersForBot(p(), botId);
}

export async function listUsersByPhones(phones: string[]) {
  return userRepo.listUsersByPhones(p(), phones);
}

export async function isAdmin(phone: string): Promise<boolean> {
  const user = await getUser(phone);
  return user?.role === 'admin' && user.isActive;
}

export async function getAllActiveUsers() {
  return userRepo.listActivePhones(p());
}

/**
 * Returns the subset of `phones` that have interacted with the bot at least once
 * (i.e. have a ReminderCompletion record).  Phones NOT in the returned set are
 * considered "cold contacts" — the primary trigger for WhatsApp error 463.
 */
export async function getPhonesWithInteraction(
  phones: string[],
): Promise<Set<string>> {
  return userRepo.findPhonesWithInteraction(p(), phones);
}

export async function getAllAdmins() {
  return userRepo.listAdminPhones(p());
}

export async function getUserStatsForDate(
  date: string,
): Promise<import('../types').UserStats> {
  const prisma = p();
  const [totalUsers, activeUsers, leavePhones, summaryRows] = await Promise.all(
    [
      prisma.user.count(),
      prisma.user.count({ where: { isActive: true } }),
      prisma.leaveRequest.groupBy({
        by: ['phone'],
        where: {
          status: 'approved',
          startDate: { lte: date },
          endDate: { gte: date },
        },
      }),
      prisma.reminderCompletion.groupBy({
        by: ['reminderId'],
        where: { date },
        _count: { reminderId: true },
      }),
    ],
  );

  const titles = await prisma.reminderDefinition.findMany({
    select: { id: true, title: true, scope: true },
  });
  const titleById = new Map(
    titles.map((t) => [
      t.id,
      t.scope === 'personal' ? '[Pengingat Pribadi — Konten Disamarkan]' : t.title,
    ]),
  );

  return {
    totalUsers,
    activeUsers,
    onLeaveToday: leavePhones.length,
    completionSummary: summaryRows.map((row) => ({
      reminderId: row.reminderId,
      title: titleById.get(row.reminderId) ?? row.reminderId,
      count: row._count.reminderId,
    })),
  };
}

export async function listUsersSearchWeb(
  q: string | undefined,
  take: number,
  skip: number,
  trust?: import('../types').ContactTrust,
  menara?: 'linked',
  active?: true,
  botId?: string,
) {
  return userRepo.listUsersSearch(p(), { q, trust, take, skip, menara, active, botId });
}

export async function countMenaraPendingInviteWeb(botId?: string) {
  return userRepo.countMenaraPendingInvite(p(), botId);
}
