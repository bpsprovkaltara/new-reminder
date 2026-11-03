import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { WAMessage } from '@whiskeysockets/baileys';
import {
  ingestContactIntoLidMap,
  isLidJid,
  isPnJid,
  pickIncomingSenderJids,
} from '../../src/modules/whatsapp-lid';

test('isPnJid accepts standard and hosted phone JIDs', () => {
  assert.equal(isPnJid('6281234567890@s.whatsapp.net'), true);
  assert.equal(isPnJid('6281234567890@hosted'), true);
  assert.equal(isPnJid('196554950504542@lid'), false);
});

test('pickIncomingSenderJids uses remoteJidAlt for LID-addressed 1:1 chats', () => {
  const message = {
    key: {
      remoteJid: '196554950504542@lid',
      remoteJidAlt: '6281234567890@s.whatsapp.net',
      fromMe: false,
      id: 'ABC',
    },
  } as WAMessage;

  assert.deepEqual(pickIncomingSenderJids(message), {
    rawFrom: '196554950504542@lid',
    pnAlt: '6281234567890@s.whatsapp.net',
  });
});

test('pickIncomingSenderJids prefers participantAlt in groups', () => {
  const message = {
    key: {
      remoteJid: '120363000@g.us',
      participant: '196554950504542@lid',
      participantAlt: '6281234567890@s.whatsapp.net',
      fromMe: false,
      id: 'ABC',
    },
  } as WAMessage;

  assert.deepEqual(pickIncomingSenderJids(message), {
    rawFrom: '196554950504542@lid',
    pnAlt: '6281234567890@s.whatsapp.net',
  });
});

test('ingestContactIntoLidMap stores lid/id and lid/phoneNumber pairs', () => {
  const map = new Map<string, string>();
  const added = ingestContactIntoLidMap(
    {
      id: '6281234567890@s.whatsapp.net',
      lid: '196554950504542@lid',
      phoneNumber: '6281234567890@s.whatsapp.net',
    },
    map,
  );

  assert.equal(added, 2);
  assert.equal(map.get('196554950504542@lid'), '6281234567890@s.whatsapp.net');
});

test('isLidJid detects linked IDs', () => {
  assert.equal(isLidJid('196554950504542@lid'), true);
  assert.equal(isLidJid('6281234567890@s.whatsapp.net'), false);
});
