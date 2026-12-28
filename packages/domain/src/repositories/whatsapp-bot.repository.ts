import type { PrismaClient, WhatsappBot, WhatsappBotStatus } from '@prisma/client';
import { getPrisma } from '../infra/prisma';

export type WhatsappBotRecord = WhatsappBot;

export type CreateWhatsappBotInput = {
  id?: string;
  name: string;
  sessionId: string;
  phone?: string | null;
  status?: WhatsappBotStatus;
  pairedAt?: Date | null;
};

const CONFIG_ID = 'default';

function prisma(): PrismaClient {
  return getPrisma();
}

export async function listWhatsappBots(): Promise<WhatsappBotRecord[]> {
  return prisma().whatsappBot.findMany({
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

export async function getWhatsappBotById(id: string): Promise<WhatsappBotRecord | null> {
  return prisma().whatsappBot.findUnique({ where: { id } });
}

export async function getWhatsappBotBySessionId(
  sessionId: string,
): Promise<WhatsappBotRecord | null> {
  return prisma().whatsappBot.findUnique({ where: { sessionId } });
}

export async function getWhatsappBotByPhone(phone: string): Promise<WhatsappBotRecord | null> {
  return prisma().whatsappBot.findUnique({ where: { phone } });
}

export async function createWhatsappBot(
  input: CreateWhatsappBotInput,
): Promise<WhatsappBotRecord> {
  return prisma().whatsappBot.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      sessionId: input.sessionId,
      phone: input.phone ?? null,
      status: input.status ?? 'pending_pairing',
      pairedAt: input.pairedAt ?? null,
    },
  });
}

export async function updateWhatsappBotName(
  id: string,
  name: string,
): Promise<WhatsappBotRecord> {
  return prisma().whatsappBot.update({
    where: { id },
    data: { name },
  });
}

export async function markWhatsappBotPaired(
  id: string,
  phone: string,
  pairedAt = new Date(),
): Promise<WhatsappBotRecord> {
  return prisma().whatsappBot.update({
    where: { id },
    data: {
      phone,
      status: 'active',
      pairedAt,
    },
  });
}

export async function updateWhatsappBotStatus(
  id: string,
  status: WhatsappBotStatus,
): Promise<WhatsappBotRecord> {
  return prisma().whatsappBot.update({
    where: { id },
    data: { status },
  });
}

export async function getPrimaryWhatsappBotId(): Promise<string | null> {
  const row = await prisma().whatsappSenderConfig.findUnique({
    where: { id: CONFIG_ID },
    select: { primaryBotId: true },
  });
  return row?.primaryBotId ?? null;
}

export async function getPrimaryWhatsappBot(): Promise<WhatsappBotRecord | null> {
  const row = await prisma().whatsappSenderConfig.findUnique({
    where: { id: CONFIG_ID },
    include: { primaryBot: true },
  });
  return row?.primaryBot ?? null;
}

/**
 * Ensures the singleton primary-bot config exists without overwriting an existing selection.
 * Returns the persisted primaryBotId.
 */
export async function ensurePrimaryWhatsappBotConfig(botId: string): Promise<string> {
  const row = await prisma().whatsappSenderConfig.upsert({
    where: { id: CONFIG_ID },
    create: { id: CONFIG_ID, primaryBotId: botId },
    update: {},
    select: { primaryBotId: true },
  });
  return row.primaryBotId;
}

export async function setPrimaryWhatsappBot(botId: string): Promise<string> {
  const row = await prisma().whatsappSenderConfig.upsert({
    where: { id: CONFIG_ID },
    create: { id: CONFIG_ID, primaryBotId: botId },
    update: { primaryBotId: botId },
    select: { primaryBotId: true },
  });
  return row.primaryBotId;
}

export type BackfillUnboundCounts = {
  reminderDefinitions: number;
  apiKeys: number;
  reminderDeliveries: number;
  notifications: number;
  autoResendStates: number;
  pendingReminderContexts: number;
};

/**
 * Atomically binds any NULL `bot_id` rows across all 6 sender-bound tables to `botId`
 * without ever overwriting existing assignments.
 */
export async function backfillUnboundSenderBindings(botId: string): Promise<BackfillUnboundCounts> {
  const client = prisma();
  const [
    reminderDefinitions,
    apiKeys,
    reminderDeliveries,
    notifications,
    autoResendStates,
    pendingReminderContexts,
  ] = await client.$transaction([
    client.reminderDefinition.updateMany({ where: { botId: null }, data: { botId } }),
    client.apiKey.updateMany({ where: { botId: null }, data: { botId } }),
    client.reminderDelivery.updateMany({ where: { botId: null }, data: { botId } }),
    client.notification.updateMany({ where: { botId: null }, data: { botId } }),
    client.autoResendState.updateMany({ where: { botId: null }, data: { botId } }),
    client.pendingReminderContext.updateMany({ where: { botId: null }, data: { botId } }),
  ]);
  return {
    reminderDefinitions: reminderDefinitions.count,
    apiKeys: apiKeys.count,
    reminderDeliveries: reminderDeliveries.count,
    notifications: notifications.count,
    autoResendStates: autoResendStates.count,
    pendingReminderContexts: pendingReminderContexts.count,
  };
}
