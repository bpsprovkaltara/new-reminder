import type { AnyMessageContent } from '@whiskeysockets/baileys';
import { defaults } from '../config/defaults';
import { normalizePhone } from './user-import.service';

function escapeVcardField(value: string): string {
  return value.replace(/[\\;,\n\r]/g, (ch) => {
    if (ch === '\n' || ch === '\r') return ' ';
    return `\\${ch}`;
  });
}

export type BotVcardPayload = {
  displayName: string;
  vcard: string;
  messageContent: AnyMessageContent;
};

/**
 * Builds a WhatsApp vCard 3.0 contact card payload for the bot's official identity
 * so employees can save the number in one tap upon onboarding or activation invite.
 */
export function buildBotVcard(params: {
  displayName: string;
  org?: string;
  botPhone?: string;
}): BotVcardPayload {
  const displayName = params.displayName.trim() || 'BPS Reminder Bot';
  const org = (params.org ?? '').trim();
  const rawPhone = (params.botPhone ?? defaults.BOT_PHONE).trim();
  const waid = normalizePhone(rawPhone) ?? rawPhone.replace(/\D/g, '');
  const telDisplay = waid ? `+${waid}` : '';

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${escapeVcardField(displayName)}`,
    `N:;${escapeVcardField(displayName)};;;`,
  ];
  if (org) {
    lines.push(`ORG:${escapeVcardField(org)};`);
  }
  if (waid) {
    lines.push(`TEL;type=CELL;type=VOICE;waid=${waid}:${telDisplay}`);
  }
  lines.push('END:VCARD');

  const vcard = lines.join('\n');
  return {
    displayName,
    vcard,
    messageContent: {
      contacts: {
        displayName,
        contacts: [{ vcard }],
      },
    },
  };
}
