import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import { waState } from '../../src/modules/whatsapp/state';
import {
  parseNativeFlowId,
  extractTextFromBaileysMessage,
  extractInteractiveIdFromBaileysMessage,
  mapMessageType,
  normalizeIncomingMessage,
} from '../../src/modules/whatsapp/incoming';
import * as lidMap from '../../src/modules/whatsapp/lid-map';
import * as outbound from '../../src/modules/whatsapp/outbound';

const PN = '6281234567890@s.whatsapp.net';
const LID = '196554950504542@lid';

beforeEach(() => {
  waState.lidToJidMap.clear();
  waState.sock = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('parseNativeFlowId reads id, button_id, response_json, and name', () => {
  assert.equal(parseNativeFlowId(undefined), null);
  assert.equal(parseNativeFlowId({ name: 'flow-only' }), 'flow-only');
  assert.equal(
    parseNativeFlowId({ paramsJson: JSON.stringify({ id: 'btn-a' }), name: 'ignored' }),
    'btn-a',
  );
  assert.equal(parseNativeFlowId({ paramsJson: JSON.stringify({ button_id: 'btn-b' }) }), 'btn-b');
  assert.equal(
    parseNativeFlowId({ paramsJson: JSON.stringify({ response_json: { id: 'btn-c' } }) }),
    'btn-c',
  );
  assert.equal(parseNativeFlowId({ paramsJson: '{not json', name: 'fallback' }), 'fallback');
  assert.equal(parseNativeFlowId({ paramsJson: '{not json' }), null);
  assert.equal(parseNativeFlowId({ paramsJson: JSON.stringify({}), name: 'from-name' }), 'from-name');
});

test('extractTextFromBaileysMessage collects conversation, extended, and captions', () => {
  assert.equal(extractTextFromBaileysMessage({} as WAMessage), '');
  const conv = { message: { conversation: '  hi  ' } } as WAMessage;
  assert.equal(extractTextFromBaileysMessage(conv), 'hi');
  const ext = { message: { extendedTextMessage: { text: 'ext' } } } as WAMessage;
  assert.equal(extractTextFromBaileysMessage(ext), 'ext');
  const img = { message: { imageMessage: { caption: 'cap' } } } as WAMessage;
  assert.equal(extractTextFromBaileysMessage(img), 'cap');
  const vid = { message: { videoMessage: { caption: 'vcap' } } } as WAMessage;
  assert.equal(extractTextFromBaileysMessage(vid), 'vcap');
});

test('extractInteractiveIdFromBaileysMessage prefers button, list, template, and native flow', () => {
  assert.equal(extractInteractiveIdFromBaileysMessage({} as WAMessage), null);
  const btn = {
    message: { buttonsResponseMessage: { selectedButtonId: 'done' } },
  } as WAMessage;
  assert.equal(extractInteractiveIdFromBaileysMessage(btn), 'done');
  const list = {
    message: { listResponseMessage: { singleSelectReply: { selectedRowId: 'row-1' } } },
  } as WAMessage;
  assert.equal(extractInteractiveIdFromBaileysMessage(list), 'row-1');
  const tpl = { message: { templateButtonReplyMessage: { selectedId: 'tpl' } } } as WAMessage;
  assert.equal(extractInteractiveIdFromBaileysMessage(tpl), 'tpl');
  const flow = {
    message: {
      interactiveResponseMessage: {
        nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: 'flow-1' }) },
      },
    },
  } as WAMessage;
  assert.equal(extractInteractiveIdFromBaileysMessage(flow), 'flow-1');
});

test('mapMessageType classifies interactive and text payloads', () => {
  assert.equal(mapMessageType({} as WAMessage), 'unknown');
  assert.equal(
    mapMessageType({ message: { buttonsResponseMessage: {} } } as WAMessage),
    'buttons_response',
  );
  assert.equal(
    mapMessageType({ message: { listResponseMessage: {} } } as WAMessage),
    'list_response',
  );
  assert.equal(
    mapMessageType({ message: { conversation: 'x' } } as WAMessage),
    'text',
  );
  assert.equal(
    mapMessageType({ message: { extendedTextMessage: { text: 'y' } } } as WAMessage),
    'text',
  );
  assert.equal(mapMessageType({ message: { stickerMessage: {} } } as WAMessage), 'other');
});

test('normalizeIncomingMessage resolves LID via pnAlt and calls reply on the LID JID', async () => {
  const persist = vi.spyOn(lidMap, 'persistLidMapping').mockResolvedValue();
  const sendSpy = vi.spyOn(outbound, 'sendMessage').mockResolvedValue({ key: { id: 'out-1' } });
  const message = {
    key: { id: 'in-1', remoteJid: LID, remoteJidAlt: PN, fromMe: false },
    message: { conversation: 'hello' },
  } as WAMessage;

  const normalized = await normalizeIncomingMessage(message);
  assert.equal(normalized.from, PN);
  assert.equal(normalized.body, 'hello');
  assert.equal(normalized.type, 'text');
  assert.equal(persist.mock.calls.length, 1);
  await normalized.reply('thanks');
  assert.deepEqual(sendSpy.mock.calls[0]?.slice(0, 2), [LID, 'thanks']);
});

test('normalizeIncomingMessage uses cache then store lookup for bare LID', async () => {
  waState.lidToJidMap.set(LID, PN);
  const resolveSpy = vi.spyOn(lidMap, 'resolveLidToPnJid');
  const message = {
    key: { id: 'in-2', remoteJid: LID, fromMe: false },
    message: { extendedTextMessage: { text: 'cached' } },
  } as WAMessage;
  const fromCache = await normalizeIncomingMessage(message);
  assert.equal(fromCache.from, PN);
  assert.equal(resolveSpy.mock.calls.length, 0);

  waState.lidToJidMap.clear();
  resolveSpy.mockResolvedValueOnce(PN);
  const fromStore = await normalizeIncomingMessage(message);
  assert.equal(fromStore.from, PN);
  assert.equal(resolveSpy.mock.calls.length, 1);

  resolveSpy.mockResolvedValueOnce(null);
  const unresolved = await normalizeIncomingMessage(message);
  assert.equal(unresolved.from, LID);
});

test('normalizeIncomingMessage prefers interactive id over text body', async () => {
  const message = {
    key: { id: 'in-3', remoteJid: PN, fromMe: false },
    message: {
      conversation: 'ignored',
      buttonsResponseMessage: { selectedButtonId: 'ack' },
    },
  } as WAMessage;
  const normalized = await normalizeIncomingMessage(message);
  assert.equal(normalized.body, 'ack');
  assert.equal(normalized.selectedButtonId, 'ack');
  const contact = await normalized.getContact();
  assert.equal(contact.number, '6281234567890');
});