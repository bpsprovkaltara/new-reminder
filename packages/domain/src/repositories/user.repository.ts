import type { Prisma, PrismaClient } from '@prisma/client';
import type { ContactTrust, Role, UserRow } from '../db/types';

const DEFAULT_BOT_ID = 'bot_default';

function jsonToString(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? []);
}

const USER_SELECT = {
  phone: true,
  name: true,
  role: true,
  isActive: true,
  contactTrust: true,
  verifiedAt: true,
  menaraPegawaiId: true,
  reminderPagi: true,
  reminderSore: true,
  hariKerja: true,
  maxFollowups: true,
} as const;

export function mapUserRow(row: {
  phone: string;
  name: string;
  role: string;
  isActive: boolean;
  contactTrust?: string;
  verifiedAt?: Date | null;
  menaraPegawaiId?: string | null;
  reminderPagi: string;
  reminderSore: string;
  hariKerja: unknown;
  maxFollowups: number;
}): UserRow {
  return {
    phone: row.phone,
    name: row.name,
    role: row.role as Role,
    isActive: row.isActive,
    contactTrust: (row.contactTrust as ContactTrust | undefined) ?? 'cold',
    verifiedAt: row.verifiedAt ?? null,
    menaraPegawaiId: row.menaraPegawaiId ?? null,
    reminderPagi: row.reminderPagi,
    reminderSore: row.reminderSore,
    hariKerja: jsonToString(row.hariKerja),
    maxFollowups: row.maxFollowups,
  };
}

export async function findUserByPhone(
  prisma: PrismaClient,
  phone: string,
): Promise<UserRow | null> {
  const row = await prisma.user.findUnique({
    where: { phone },
    select: USER_SELECT,
  });
  return row ? mapUserRow(row) : null;
}

function buildVerifiedWhereForBot(botId: string): Prisma.UserWhereInput {
  if (botId === DEFAULT_BOT_ID) {
    return {
      OR: [
        { botTrusts: { some: { botId, contactTrust: 'verified' } } },
        {
          AND: [
            { contactTrust: 'verified' },
            { botTrusts: { none: { botId } } },
          ],
        },
      ],
    };
  }
  return {
    botTrusts: { some: { botId, contactTrust: 'verified' } },
  };
}

function resolveUserTrustForBot(
  row: {
    contactTrust?: string;
    verifiedAt?: Date | null;
    botTrusts?: Array<{ contactTrust: string; verifiedAt: Date | null }>;
  },
  botId: string,
): { contactTrust: ContactTrust; verifiedAt: Date | null } {
  const entry = row.botTrusts?.[0];
  if (entry) {
    return {
      contactTrust: (entry.contactTrust as ContactTrust) ?? 'cold',
      verifiedAt: entry.verifiedAt ?? null,
    };
  }
  if (botId === DEFAULT_BOT_ID) {
    return {
      contactTrust: (row.contactTrust as ContactTrust | undefined) ?? 'cold',
      verifiedAt: row.verifiedAt ?? null,
    };
  }
  return { contactTrust: 'cold', verifiedAt: null };
}

export async function getUserBotTrust(
  prisma: PrismaClient,
  phone: string,
  botId: string = DEFAULT_BOT_ID,
): Promise<{ contactTrust: ContactTrust; verifiedAt: Date | null }> {
  const trustModel = (prisma as unknown as { userBotTrust?: PrismaClient['userBotTrust'] }).userBotTrust;
  if (trustModel?.findUnique) {
    const entry = await trustModel.findUnique({
      where: { phone_botId: { phone, botId } },
      select: { contactTrust: true, verifiedAt: true },
    });
    if (entry) {
      return {
        contactTrust: entry.contactTrust as ContactTrust,
        verifiedAt: entry.verifiedAt ?? null,
      };
    }
  }
  if (botId === DEFAULT_BOT_ID) {
    const user = await prisma.user.findUnique({
      where: { phone },
      select: { contactTrust: true, verifiedAt: true },
    });
    if (user) {
      return {
        contactTrust: (user.contactTrust as ContactTrust | undefined) ?? 'cold',
        verifiedAt: user.verifiedAt ?? null,
      };
    }
  }
  return { contactTrust: 'cold', verifiedAt: null };
}

export async function isUserVerifiedForBot(
  prisma: PrismaClient,
  phone: string,
  botId: string = DEFAULT_BOT_ID,
): Promise<boolean> {
  const trust = await getUserBotTrust(prisma, phone, botId);
  return trust.contactTrust === 'verified';
}

export async function listVerifiedPhonesForBot(
  prisma: PrismaClient,
  botId: string = DEFAULT_BOT_ID,
  phones?: string[],
): Promise<Set<string>> {
  if (phones && phones.length === 0) return new Set();
  const where: Prisma.UserWhereInput = {
    ...(phones ? { phone: { in: phones } } : {}),
    ...buildVerifiedWhereForBot(botId),
  };
  const rows = await prisma.user.findMany({
    where,
    select: { phone: true },
  });
  return new Set(rows.map((r) => r.phone));
}

export async function promoteUserToVerified(
  prisma: PrismaClient,
  phone: string,
  botId: string = DEFAULT_BOT_ID,
): Promise<boolean> {
  const now = new Date();
  const trustModel = (prisma as unknown as { userBotTrust?: PrismaClient['userBotTrust'] }).userBotTrust;

  if (!trustModel?.findUnique) {
    // Unit-test mock fallback when userBotTrust delegate is absent.
    const res = await prisma.user.updateMany({
      where: { phone, contactTrust: 'cold' },
      data: { contactTrust: 'verified', verifiedAt: now },
    });
    return res.count > 0;
  }

  const user = await prisma.user.findUnique({
    where: { phone },
    select: { phone: true, contactTrust: true, verifiedAt: true },
  });
  if (!user) return false;

  const existing = await trustModel.findUnique({
    where: { phone_botId: { phone, botId } },
    select: { contactTrust: true },
  });

  if (existing?.contactTrust === 'verified') {
    if (botId === DEFAULT_BOT_ID && user.contactTrust !== 'verified') {
      await prisma.user.updateMany({
        where: { phone, contactTrust: 'cold' },
        data: { contactTrust: 'verified', verifiedAt: now },
      });
    }
    return false;
  }

  const alreadyLegacyVerified = botId === DEFAULT_BOT_ID && user.contactTrust === 'verified';

  await trustModel.upsert({
    where: { phone_botId: { phone, botId } },
    create: {
      phone,
      botId,
      contactTrust: 'verified',
      verifiedAt: alreadyLegacyVerified ? (user.verifiedAt ?? now) : now,
    },
    update: {
      contactTrust: 'verified',
      verifiedAt: alreadyLegacyVerified ? (user.verifiedAt ?? now) : now,
    },
  });

  if (botId === DEFAULT_BOT_ID && user.contactTrust !== 'verified') {
    await prisma.user.updateMany({
      where: { phone, contactTrust: 'cold' },
      data: { contactTrust: 'verified', verifiedAt: now },
    });
  }

  return !alreadyLegacyVerified;
}

export async function upsertUserRow(
  prisma: PrismaClient,
  phone: string,
  name: string,
  role: Role = 'user',
): Promise<void> {
  await prisma.user.upsert({
    where: { phone },
    create: { phone, name, role, isActive: true },
    update: { name, role },
  });
}

/** Creates a `user` or renames an existing one; never touches an existing role. */
export async function upsertUserKeepRole(prisma: PrismaClient, phone: string, name: string): Promise<void> {
  await prisma.user.upsert({
    where: { phone },
    create: { phone, name, role: 'user', isActive: true },
    update: { name },
  });
}

export async function updateUserField(
  prisma: PrismaClient,
  phone: string,
  field:
    'reminderPagi' | 'reminderSore' | 'hariKerja' | 'maxFollowups' | 'isActive',
  value: string | number | boolean | object,
): Promise<void> {
  const data: Record<string, unknown> = { [field]: value };
  // An admin's change replaces the sync's marker; saving the same value again is not a change.
  if (field === 'isActive') data.deactivatedByMenara = false;
  await prisma.user.updateMany({
    where: { phone, ...(field === 'isActive' ? { isActive: { not: value as boolean } } : {}) },
    data: data as Record<string, never>,
  });
}

export async function deleteUserCascade(
  prisma: PrismaClient,
  phone: string,
): Promise<boolean> {
  const exists = await prisma.user.findUnique({
    where: { phone },
    select: { phone: true },
  });
  if (!exists) return false;
  await prisma.$transaction([
    prisma.attendanceLog.deleteMany({ where: { phone } }),
    prisma.reminderCompletion.deleteMany({ where: { phone } }),
    prisma.flowState.deleteMany({ where: { phone } }),
    prisma.pendingReminderContext.deleteMany({ where: { phone } }),
    prisma.autoResendState.deleteMany({ where: { phone } }),
    prisma.leaveRequest.deleteMany({ where: { phone } }),
    prisma.rateLimit.deleteMany({ where: { phone } }),
    prisma.user.delete({ where: { phone } }),
  ]);
  return true;
}

export async function listAllUsers(prisma: PrismaClient): Promise<UserRow[]> {
  const rows = await prisma.user.findMany({
    select: USER_SELECT,
  });
  return rows.map(mapUserRow);
}

export async function listActivePhones(
  prisma: PrismaClient,
): Promise<Array<{ phone: string }>> {
  return prisma.user.findMany({
    where: { isActive: true },
    select: { phone: true },
  });
}

/**
 * Returns the subset of `phones` that are verified contacts (or have prior
 * ReminderCompletion history). Phones NOT in the returned set are cold contacts
 * and skipped during blasts and scheduled organizational reminders.
 */
export async function findPhonesWithInteraction(
  prisma: PrismaClient,
  phones: string[],
): Promise<Set<string>> {
  if (phones.length === 0) return new Set();
  const [verifiedRows, completionRows] = await Promise.all([
    prisma.user.findMany({
      where: { phone: { in: phones }, contactTrust: 'verified' },
      select: { phone: true },
    }),
    prisma.reminderCompletion.findMany({
      where: { phone: { in: phones } },
      select: { phone: true },
      distinct: ['phone'],
    }),
  ]);
  const out = new Set<string>();
  for (const r of verifiedRows) out.add(r.phone);
  for (const r of completionRows) out.add(r.phone);
  return out;
}

export async function listAdminPhones(
  prisma: PrismaClient,
): Promise<Array<{ phone: string }>> {
  return prisma.user.findMany({
    where: { role: 'admin', isActive: true },
    select: { phone: true },
  });
}

export async function updateDefaultReminderTimes(
  prisma: PrismaClient,
  type: 'pagi' | 'sore',
  timeValue: string,
): Promise<number> {
  if (type === 'pagi') {
    const r = await prisma.user.updateMany({
      where: { usesDefaultPagi: true },
      data: { reminderPagi: timeValue },
    });
    return r.count;
  }
  const r = await prisma.user.updateMany({
    where: { usesDefaultSore: true },
    data: { reminderSore: timeValue },
  });
  return r.count;
}

export async function listUsersSearch(
  prisma: PrismaClient,
  params: {
    q?: string;
    trust?: ContactTrust;
    take: number;
    skip: number;
    menara?: 'linked';
    active?: true;
    botId?: string;
  },
): Promise<UserRow[]> {
  const q = params.q?.trim();
  const andConditions: Prisma.UserWhereInput[] = [];
  if (q && q.length > 0) {
    andConditions.push({
      OR: [
        { phone: { contains: q } },
        { name: { contains: q, mode: 'insensitive' as const } },
      ],
    });
  }
  if (params.botId) {
    if (params.trust === 'verified') {
      andConditions.push(buildVerifiedWhereForBot(params.botId));
    } else if (params.trust === 'cold') {
      andConditions.push({ NOT: buildVerifiedWhereForBot(params.botId) });
    }
  } else if (params.trust === 'cold' || params.trust === 'verified') {
    andConditions.push({ contactTrust: params.trust });
  }
  if (params.menara === 'linked') {
    andConditions.push({ menaraPegawaiId: { not: null } });
  }
  if (params.active === true) {
    andConditions.push({ isActive: true });
  }

  const where: Prisma.UserWhereInput =
    andConditions.length === 1
      ? andConditions[0]!
      : andConditions.length > 1
        ? { AND: andConditions }
        : {};

  if (params.botId) {
    const rows = await prisma.user.findMany({
      where,
      select: {
        ...USER_SELECT,
        botTrusts: {
          where: { botId: params.botId },
          select: { contactTrust: true, verifiedAt: true },
        },
      },
      orderBy: { phone: 'asc' },
      take: params.take,
      skip: params.skip,
    });
    return rows.map((row) => {
      const resolved = resolveUserTrustForBot(row, params.botId!);
      return mapUserRow({
        ...row,
        contactTrust: resolved.contactTrust,
        verifiedAt: resolved.verifiedAt,
      });
    });
  }

  const rows = await prisma.user.findMany({
    where,
    select: USER_SELECT,
    orderBy: { phone: 'asc' },
    take: params.take,
    skip: params.skip,
  });
  return rows.map(mapUserRow);
}

/** Menara-linked, active users who are not yet Verified contacts (scoped by bot when botId is given). */
export async function countMenaraPendingInvite(
  prisma: PrismaClient,
  botId?: string,
): Promise<number> {
  if (botId) {
    return prisma.user.count({
      where: {
        menaraPegawaiId: { not: null },
        isActive: true,
        NOT: buildVerifiedWhereForBot(botId),
      },
    });
  }
  return prisma.user.count({
    where: {
      menaraPegawaiId: { not: null },
      isActive: true,
      contactTrust: { not: 'verified' },
    },
  });
}

/** Batch query of active Verified contacts for definition-first scheduler dispatch. */
export async function listActiveVerifiedUsers(prisma: PrismaClient): Promise<UserRow[]> {
  const rows = await prisma.user.findMany({
    where: { isActive: true, contactTrust: 'verified' },
    select: USER_SELECT,
    orderBy: { phone: 'asc' },
  });
  return rows.map(mapUserRow);
}

/** Batch query of active Verified contacts for a specific WhatsApp bot. */
export async function listActiveVerifiedUsersForBot(
  prisma: PrismaClient,
  botId: string = DEFAULT_BOT_ID,
): Promise<UserRow[]> {
  const rows = await prisma.user.findMany({
    where: {
      isActive: true,
      ...buildVerifiedWhereForBot(botId),
    },
    select: {
      ...USER_SELECT,
      botTrusts: {
        where: { botId },
        select: { contactTrust: true, verifiedAt: true },
      },
    },
    orderBy: { phone: 'asc' },
  });
  return rows.map((row) => {
    const resolved = resolveUserTrustForBot(row, botId);
    return mapUserRow({
      ...row,
      contactTrust: resolved.contactTrust,
      verifiedAt: resolved.verifiedAt,
    });
  });
}

/** Batch lookup of users by phone list (avoids full-table scans for custom-target reminders). */
export async function listUsersByPhones(
  prisma: PrismaClient,
  phones: string[],
): Promise<UserRow[]> {
  if (phones.length === 0) return [];
  const rows = await prisma.user.findMany({
    where: { phone: { in: phones } },
    select: USER_SELECT,
  });
  return rows.map(mapUserRow);
}
