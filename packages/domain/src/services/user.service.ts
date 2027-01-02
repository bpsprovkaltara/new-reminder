import * as db from '../db/database';
import type { Role, UserRow } from '../db/types';
import { isReachOutBlocked } from '../infra/reachout-suppression';
import { enqueueActivationInvite } from '../queues/reminder-queue';
import { auditActor, type WebAuth } from '../web/auth';
import { HttpError } from '../web/http';
import { NO_NUMBER_PREFIX, dedupeByPhone, normalizePhone, parseCsvRows } from './user-import.service';
import { resolveDefaultSenderBotId } from './whatsapp-bot.service';

export type UserInput = Partial<
  Pick<UserRow, 'phone' | 'name' | 'role' | 'reminderPagi' | 'reminderSore' | 'hariKerja' | 'maxFollowups' | 'isActive'>
>;

/** Registration data that Menara owns; only a sync changes it. */
function assertNotManagedByMenara(user: UserRow | null, input: UserInput): void {
  if (!user?.menaraPegawaiId) return;
  const fields: string[] = [];
  if (input.name !== undefined && input.name !== user.name) fields.push('name');
  if (input.phone !== undefined && (normalizePhone(input.phone) ?? input.phone) !== user.phone) fields.push('phone');
  if (fields.length > 0) throw new HttpError(409, 'menara_managed_field', { fields });
}

/** An API key never decides who is an admin. */
function assertMaySetRole(role: Role | undefined, auth: WebAuth): void {
  if (role !== undefined && auth.kind !== 'admin') throw new HttpError(403, 'forbidden');
}

/** By the canonical number, or as given for a row stored before numbers were normalised. */
async function findUser(phone: string): Promise<UserRow | null> {
  const canonical = normalizePhone(phone);
  return (canonical && (await db.getUser(canonical))) || db.getUser(phone);
}

async function existingUser(phone: string): Promise<UserRow> {
  const user = await findUser(phone);
  if (!user) throw new HttpError(404, 'not_found');
  return user;
}

/** Creates a user or renames the one with this number. Without `role`, an existing user keeps theirs. */
export async function saveUser(
  input: Pick<UserInput, 'phone' | 'name' | 'role'>,
  auth: WebAuth,
): Promise<string> {
  const { name, role } = input;
  if (!input.phone || !name) throw new HttpError(400, 'phone_name_required');
  const phone = normalizePhone(input.phone);
  if (!phone) throw new HttpError(400, 'invalid_phone');
  assertMaySetRole(role, auth);
  assertNotManagedByMenara(await db.getUser(phone), { name });
  if (role === undefined) await db.upsertUserKeepRole(phone, name);
  else await db.upsertUser(phone, name, role);
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'user_upsert',
    targetType: 'user',
    targetId: phone,
    metadata: {},
  });
  return phone;
}

const SETTINGS = ['reminderPagi', 'reminderSore', 'hariKerja', 'maxFollowups', 'isActive'] as const;

/** Changes only the fields that are present. The phone number identifies the user, so it never changes here. */
export async function updateUser(rawPhone: string, input: UserInput, auth: WebAuth): Promise<void> {
  const user = await existingUser(rawPhone);
  assertMaySetRole(input.role, auth);
  assertNotManagedByMenara(user, input);
  if (input.isActive && user.phone.startsWith(NO_NUMBER_PREFIX)) throw new HttpError(409, 'missing_phone');
  if (input.name !== undefined || input.role !== undefined) {
    await db.upsertUser(user.phone, input.name ?? user.name, input.role ?? user.role);
  }
  for (const field of SETTINGS) {
    const value = input[field];
    if (value !== undefined) await db.updateUserSetting(user.phone, field, value);
  }
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'user_patch',
    targetType: 'user',
    targetId: user.phone,
    metadata: {},
  });
}

export async function deleteUser(rawPhone: string, auth: WebAuth): Promise<void> {
  const user = await existingUser(rawPhone);
  if (user.menaraPegawaiId) throw new HttpError(409, 'menara_user_delete_forbidden');
  if (!(await db.removeUser(user.phone))) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'user_delete',
    targetType: 'user',
    targetId: user.phone,
    metadata: {},
  });
}

export async function resolveUsersViewBotId(rawBotId?: string): Promise<string> {
  const trimmed = rawBotId?.trim();
  if (trimmed) {
    const bot = await db.getWhatsappBotById(trimmed);
    if (!bot) throw new HttpError(404, 'bot_not_found');
    return bot.id;
  }
  return resolveDefaultSenderBotId();
}

async function resolveInviteBot(rawBotId?: string) {
  const targetBotId = rawBotId?.trim() || (await resolveDefaultSenderBotId());
  const bot = await db.getWhatsappBotById(targetBotId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  if (bot.status !== 'active') throw new HttpError(409, 'bot_pending_pairing');
  return bot;
}

/** Queues the message that asks a Cold contact to write to the selected bot. Only ever sent by hand (ADR 0006). */
export async function inviteUser(rawPhone: string, adminId: string, rawBotId?: string): Promise<string> {
  const bot = await resolveInviteBot(rawBotId);
  const user = await existingUser(rawPhone);
  if (!user.isActive) throw new HttpError(400, 'user_inactive');
  if (await db.isUserVerifiedForBot(user.phone, bot.id)) {
    throw new HttpError(409, 'already_verified');
  }
  if (await isReachOutBlocked(user.phone, bot.id)) {
    throw new HttpError(409, 'reachout_restricted');
  }
  await enqueueActivationInvite({ phone: user.phone, name: user.name, botId: bot.id });
  await db.writeAdminAudit({
    actorAdminId: adminId,
    action: 'user_activation_invite',
    targetType: 'user',
    targetId: user.phone,
    metadata: { botId: bot.id },
  });
  return user.phone;
}

type BulkSkipReason =
  | 'not_found'
  | 'admin'
  | 'already_in_state'
  | 'user_inactive'
  | 'already_verified'
  | 'reachout_restricted'
  | 'menara_linked'
  | 'missing_phone';

type BulkContext = {
  botId?: string;
  verifiedPhones?: Set<string>;
};

type BulkAction = {
  auditAction: string;
  /** Why this user is left alone, if they are. */
  skip: (user: UserRow, ctx: BulkContext) => Promise<BulkSkipReason | null> | BulkSkipReason | null;
  apply: (user: UserRow, ctx: BulkContext) => Promise<unknown>;
};

const bulkActions = {
  activate: {
    auditAction: 'user_patch',
    skip: (user) => {
      if (user.phone.startsWith(NO_NUMBER_PREFIX)) return 'missing_phone';
      return user.isActive ? 'already_in_state' : null;
    },
    apply: (user) => db.updateUserSetting(user.phone, 'isActive', true),
  },
  deactivate: {
    auditAction: 'user_patch',
    skip: (user) => {
      if (user.role === 'admin') return 'admin';
      return user.isActive ? null : 'already_in_state';
    },
    apply: (user) => db.updateUserSetting(user.phone, 'isActive', false),
  },
  invite: {
    auditAction: 'user_activation_invite',
    skip: async (user, ctx) => {
      if (!user.isActive) return 'user_inactive';
      if (ctx.verifiedPhones?.has(user.phone)) return 'already_verified';
      if (await isReachOutBlocked(user.phone, ctx.botId)) return 'reachout_restricted';
      return null;
    },
    apply: (user, ctx) => enqueueActivationInvite({ phone: user.phone, name: user.name, botId: ctx.botId }),
  },
  delete: {
    auditAction: 'user_delete',
    skip: (user) => {
      if (user.menaraPegawaiId) return 'menara_linked';
      return user.role === 'admin' ? 'admin' : null;
    },
    apply: (user) => db.removeUser(user.phone),
  },
} satisfies Record<string, BulkAction>;

export type BulkUserAction = keyof typeof bulkActions;
export const BULK_USER_ACTIONS = Object.keys(bulkActions) as BulkUserAction[];

/** Applies one action to many users; each one it cannot apply to is skipped with the reason. */
export async function runBulkUserAction(
  action: BulkUserAction,
  rawPhones: string[],
  adminId: string,
  options?: { botId?: string },
) {
  const { auditAction, skip, apply }: BulkAction = bulkActions[action];
  const phones = [...new Set(rawPhones.map((raw) => normalizePhone(raw) ?? raw))];
  const ctx: BulkContext = {};
  if (action === 'invite') {
    const bot = await resolveInviteBot(options?.botId);
    ctx.botId = bot.id;
    ctx.verifiedPhones = await db.listVerifiedPhonesForBot(bot.id, phones);
  }
  const usersByPhone = new Map((await db.listUsersByPhones(phones)).map((user) => [user.phone, user]));
  const succeeded: string[] = [];
  const skipped: Array<{ phone: string; reason: BulkSkipReason }> = [];

  for (const phone of phones) {
    const user = usersByPhone.get(phone);
    if (!user) {
      skipped.push({ phone, reason: 'not_found' });
      continue;
    }
    const reason = await skip(user, ctx);
    if (reason) {
      skipped.push({ phone, reason });
      continue;
    }
    await apply(user, ctx);
    await db.writeAdminAudit({
      actorAdminId: adminId,
      action: auditAction,
      targetType: 'user',
      targetId: user.phone,
      metadata: {
        bulk: true,
        action,
        ...(ctx.botId ? { botId: ctx.botId } : {}),
      },
    });
    succeeded.push(user.phone);
  }
  return { succeeded, skipped };
}

const CSV_MAX_LENGTH = 65_536;

/** Registers or renames the users in a `phone,name` CSV; an existing user keeps their role. */
export async function importUsers(csv: string, auth: WebAuth) {
  if (!csv.trim()) throw new HttpError(400, 'csv_required');
  if (csv.length > CSV_MAX_LENGTH) throw new HttpError(413, 'csv_too_large');
  const { rows, skipped } = parseCsvRows(csv, 'phone,name');
  const unique = dedupeByPhone(rows);
  const result = await db.bulkUpsertUsers(unique.map(({ phone, name }) => ({ phone, name })));
  const totals = {
    total: rows.length,
    unique: unique.length,
    inserted: result.inserted,
    updated: result.updated,
    skipped: skipped.length,
    failed: result.errors.length,
  };
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'user_bulk_upsert',
    targetType: 'user',
    targetId: null,
    metadata: totals,
  });
  return { ...totals, skippedRows: skipped, errors: result.errors };
}
