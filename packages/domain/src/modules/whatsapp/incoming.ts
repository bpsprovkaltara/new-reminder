import { proto, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import type { IncomingMessage } from '../../interfaces/whatsapp/incoming-message';
import { logWhatsapp as logger } from '../../logger';
import { isLidJid, pickIncomingSenderJids } from '../whatsapp-lid';
import { getCachedLidMapping, persistLidMapping, resolveLidToPnJid } from './lid-map';
import { sendMessage } from './outbound';
import { jidToPhone } from './util';

export function parseNativeFlowId(nativeFlow: proto.Message.IInteractiveResponseMessage['nativeFlowResponseMessage']): string | null {
  if (!nativeFlow) return null;
  if (nativeFlow.paramsJson) {
    try {
      const parsed = JSON.parse(nativeFlow.paramsJson) as {
        id?: string;
        button_id?: string;
        response_json?: { id?: string };
      };
      return parsed.id ?? parsed.button_id ?? parsed.response_json?.id ?? nativeFlow.name ?? null;
    } catch {
      return nativeFlow.name ?? null;
    }
  }
  return nativeFlow.name ?? null;
}

export function extractTextFromBaileysMessage(m: WAMessage): string {
  const msg = m.message;
  if (!msg) return '';
  return (
    msg.conversation
    ?? msg.extendedTextMessage?.text
    ?? msg.imageMessage?.caption
    ?? msg.videoMessage?.caption
    ?? ''
  ).trim();
}

export function extractInteractiveIdFromBaileysMessage(m: WAMessage): string | null {
  const msg = m.message;
  if (!msg) return null;
  return (
    msg.buttonsResponseMessage?.selectedButtonId
    ?? msg.listResponseMessage?.singleSelectReply?.selectedRowId
    ?? msg.templateButtonReplyMessage?.selectedId
    ?? parseNativeFlowId(msg.interactiveResponseMessage?.nativeFlowResponseMessage)
    ?? null
  );
}

export function extractQuotedMessageIdFromBaileysMessage(m: WAMessage): string | null {
  const msg = m.message;
  if (!msg) return null;
  return (
    msg.extendedTextMessage?.contextInfo?.stanzaId
    ?? msg.imageMessage?.contextInfo?.stanzaId
    ?? msg.videoMessage?.contextInfo?.stanzaId
    ?? msg.buttonsResponseMessage?.contextInfo?.stanzaId
    ?? msg.listResponseMessage?.contextInfo?.stanzaId
    ?? null
  );
}

export function mapMessageType(m: WAMessage): string {
  if (!m.message) return 'unknown';
  if (m.message.buttonsResponseMessage) return 'buttons_response';
  if (m.message.listResponseMessage) return 'list_response';
  if (m.message.conversation || m.message.extendedTextMessage) return 'text';
  return 'other';
}

export async function normalizeIncomingMessage(
  m: WAMessage,
  botId?: string,
  sockOverride?: WASocket | null,
): Promise<IncomingMessage> {
  const { rawFrom, pnAlt } = pickIncomingSenderJids(m);
  const replyJid = rawFrom;

  let from = rawFrom;
  let resolutionSource: string | null = null;

  if (pnAlt && isLidJid(rawFrom)) {
    from = pnAlt;
    resolutionSource = 'message_alt';
    void persistLidMapping(rawFrom, pnAlt, botId, sockOverride);
  } else if (isLidJid(rawFrom)) {
    const cached = getCachedLidMapping(rawFrom, botId);
    if (cached) {
      from = cached;
      resolutionSource = 'cache';
    } else {
      const resolved = await resolveLidToPnJid(rawFrom, botId, sockOverride);
      if (resolved) {
        from = resolved;
        resolutionSource = 'store_or_usync';
      }
    }
  }

  if (isLidJid(rawFrom)) {
    logger.info(
      {
        botId: botId ?? null,
        rawFrom,
        pnAlt: pnAlt ?? null,
        resolved: isLidJid(from) ? null : from,
        resolutionSource,
      },
      '[WhatsApp] @lid resolution',
    );
  }

  const fromPhone = jidToPhone(from);

  const interactiveId = extractInteractiveIdFromBaileysMessage(m);
  const textBody = extractTextFromBaileysMessage(m);
  const body = interactiveId ?? textBody;

  return {
    id: m.key.id ?? '',
    ...(botId ? { botId } : {}),
    from,
    body,
    type: mapMessageType(m),
    selectedButtonId: m.message?.buttonsResponseMessage?.selectedButtonId ?? null,
    selectedRowId: m.message?.listResponseMessage?.singleSelectReply?.selectedRowId ?? null,
    quotedMessageId: extractQuotedMessageIdFromBaileysMessage(m),
    raw: m,
    getContact: async () => ({
      number: fromPhone,
      id: { user: fromPhone },
    }),
    reply: async (text: string) =>
      sendMessage(replyJid, text, { quoted: m, lane: 'urgent', ...(botId ? { botId } : {}) }),
  };
}

