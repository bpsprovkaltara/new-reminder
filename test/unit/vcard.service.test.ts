import assert from 'node:assert/strict';
import { test } from 'vitest';
import { buildBotVcard } from '../../src/services/vcard.service';

test('buildBotVcard produces valid vCard 3.0 with normalized waid and escaped fields', () => {
  const res = buildBotVcard({
    displayName: 'BPS; Reminder, Bot',
    org: 'BPS Provinsi',
    botPhone: '0812-3456-7890',
  });

  assert.equal(res.displayName, 'BPS; Reminder, Bot');
  assert.match(res.vcard, /^BEGIN:VCARD\nVERSION:3\.0/);
  assert.match(res.vcard, /FN:BPS\\; Reminder\\, Bot/);
  assert.match(res.vcard, /ORG:BPS Provinsi;/);
  assert.match(res.vcard, /TEL;type=CELL;type=VOICE;waid=6281234567890:\+6281234567890/);
  assert.match(res.vcard, /END:VCARD$/);
  const contacts = (res.messageContent as { contacts: { displayName: string; contacts: Array<{ vcard: string }> } }).contacts;
  assert.equal(contacts.displayName, 'BPS; Reminder, Bot');
  assert.equal(contacts.contacts[0]?.vcard, res.vcard);
});
