import * as whatsappBotRepo from '../../repositories/whatsapp-bot.repository';

export const listWhatsappBots = whatsappBotRepo.listWhatsappBots;
export const getWhatsappBotById = whatsappBotRepo.getWhatsappBotById;
export const getWhatsappBotBySessionId = whatsappBotRepo.getWhatsappBotBySessionId;
export const getWhatsappBotByPhone = whatsappBotRepo.getWhatsappBotByPhone;
export const createWhatsappBot = whatsappBotRepo.createWhatsappBot;
export const updateWhatsappBotName = whatsappBotRepo.updateWhatsappBotName;
export const markWhatsappBotPaired = whatsappBotRepo.markWhatsappBotPaired;
export const updateWhatsappBotStatus = whatsappBotRepo.updateWhatsappBotStatus;
export const getPrimaryWhatsappBotId = whatsappBotRepo.getPrimaryWhatsappBotId;
export const getPrimaryWhatsappBot = whatsappBotRepo.getPrimaryWhatsappBot;
export const ensurePrimaryWhatsappBotConfig = whatsappBotRepo.ensurePrimaryWhatsappBotConfig;
export const setPrimaryWhatsappBot = whatsappBotRepo.setPrimaryWhatsappBot;
export const backfillUnboundSenderBindings = whatsappBotRepo.backfillUnboundSenderBindings;
