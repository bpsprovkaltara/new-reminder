import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

// HTTP contract (#100): the loose bodies the API accepts today. Clients send
// numbers as strings, one value instead of a list, null, and fields the API
// does not know. Null depends on the declared type: "not set" for optional text,
// but false for a boolean and 0 for a number. Results are read back through the API.
vi.hoisted(() => {
  process.env.NOTIFY_DEFAULT_CALLBACK_URL = '';
});

import { getPrisma } from '../../src/infra/prisma';
import { uniquePhone } from './support/real-deps';
import { assertApiError, createCredentials, startWebApp, type Credentials, type WebApp } from './support/web-app';

const HOLIDAY = '2097-01-02';
const reminderId = `http-contract-${randomUUID()}`;
const phone = uniquePhone();

let app: WebApp;
let who: Credentials;

beforeAll(async () => {
  app = await startWebApp();
  who = await createCredentials(app);
  await getPrisma().user.create({ data: { phone, name: 'Kontrak HTTP' } });
});

afterAll(async () => {
  const prisma = getPrisma();
  await prisma.reminderDefinition.deleteMany({ where: { id: reminderId } });
  await prisma.user.deleteMany({ where: { phone } }); // cascades to notifications and leaves
  await prisma.holiday.deleteMany({ where: { date: HOLIDAY } });
  await who?.remove();
  await app.close();
});

const send = (method: string, url: string, payload: object) =>
  app.inject({ method, url, payload, headers: who.key.write });
const sendAsAdmin = (method: string, url: string, payload: object) =>
  app.inject({ method, url, payload, ...who.admin.write });
const read = async (url: string) => {
  const res = await app.inject({ url, headers: who.key.read });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
};
const readUser = async () => (await read(`/api/v1/users?q=${phone}`)).users[0];

describe('reminders', () => {
  const upsert = (fields: object) =>
    send('POST', '/api/v1/reminders', {
      id: reminderId,
      title: 'Kontrak',
      time: '08:00',
      days: [1],
      messageTemplate: 'Halo {name}',
      ...fields,
    });

  test.each<[sent: object, stored: object]>([
    [{ title: 123 }, { title: '123' }],
    [{ title: ['satu'] }, { title: 'satu' }],
    [{ maxFollowups: '3' }, { maxFollowups: 3 }],
    [{ isActive: 'false' }, { isActive: false }],
    [{ isActive: 1 }, { isActive: true }],
    [{ isActive: null }, { isActive: false }],
    [{ maxFollowups: null }, { maxFollowups: 0 }],
    [{ respectMute: 'false' }, { respectMute: false }],
    [{ days: ['1', '2'] }, { days: [1, 2] }],
    [{ days: 3 }, { days: [3] }],
    [{ days: '[1,2]' }, { days: [1, 2] }],
    [{ ackKeywords: 'hadir' }, { ackKeywords: ['hadir'] }],
    [{ ackKeywords: [1, 2] }, { ackKeywords: ['1', '2'] }],
    [{ followupIntervals: ['5', 8] }, { followupIntervals: [5, 8] }],
    [{ followupIntervalMinutes: '15' }, { followupIntervalMinutes: 15 }],
    [{ followupIntervalMinutes: '' }, { followupIntervalMinutes: null }],
    [{ followupTemplate: 5 }, { followupTemplate: '5' }],
    [{ followupTemplate: ' ', confirmedTemplate: null }, { followupTemplate: null, confirmedTemplate: null }],
    [{ ackMode: null, ackKeywords: null }, { ackMode: null, ackKeywords: null }],
    [{ followupStrategy: null, followupIntervals: null }, { followupStrategy: null, followupIntervals: null }],
    [{ time: ['09:30'], target: ['custom'] }, { time: '09:30', target: 'custom' }],
    [{ days: ['[1,2]'] }, { days: [1, 2] }],
    [{ maxFollowups: [2] }, { maxFollowups: 2 }],
    // Fields the API does not let a client set are dropped, not refused.
    [{ scope: 'personal', ownerPhone: phone, unansweredStreak: 9 }, { scope: 'organization', ownerPhone: null, unansweredStreak: 0 }],
  ])('%j is stored as %j', async (sent, stored) => {
    const res = await upsert(sent);
    assert.equal(res.statusCode, 200, res.body);
    const { reminder } = await read(`/api/v1/reminders/${reminderId}`);
    for (const [field, value] of Object.entries(stored)) assert.deepEqual(reminder[field], value, field);
  });

  test.each<[object]>([
    [{ title: ['satu', 'dua'] }],
    [{ title: {} }],
    [{ maxFollowups: '3.5' }],
    [{ maxFollowups: 'tiga' }],
    [{ maxFollowups: '' }],
    [{ isActive: 'no' }],
    [{ isActive: 2 }],
    [{ days: ['senin'] }],
    [{ days: null }],
    [{ target: '' }],
    [{ scheduleType: null }],
    [{ maxFollowups: 101 }],
    [{ days: [7] }],
    [{ days: 'senin' }],
    [{ days: true }],
    [{ days: [null] }],
    [{ ackMode: '' }],
    [{ ackKeywords: [{}] }],
    [{ followupIntervalMinutes: 0 }],
    [{ followupIntervals: [1441] }],
    [{ time: null }],
  ])('%j -> 400 validation_error', async (sent) => {
    assertApiError(await upsert(sent), 400, 'validation_error');
  });

  test('patch coerces like create', async () => {
    assert.equal((await upsert({})).statusCode, 200);
    const url = `/api/v1/reminders/${reminderId}`;
    assert.equal((await send('PATCH', url, { title: 7, maxFollowups: '2', days: '3', scope: 'personal' })).statusCode, 200);
    const { reminder } = await read(url);
    assert.equal(reminder.title, '7');
    assert.equal(reminder.maxFollowups, 2);
    assert.deepEqual(reminder.days, [3]);
    assert.equal(reminder.scope, 'organization');
  });

  test('the test-send phone may be a number', async () => {
    assert.equal((await upsert({})).statusCode, 200);
    // An unregistered number: recognised as a phone, but nothing is queued.
    const res = await send('POST', `/api/v1/reminders/${reminderId}/test`, { phone: 6280000000000 });
    assertApiError(res, 400, 'unknown_user');
  });

  test('the on/off switch takes a real boolean only', async () => {
    assert.equal((await upsert({})).statusCode, 200);
    const url = `/api/v1/reminders/${reminderId}/active`;
    for (const isActive of ['true', 1, null]) {
      assertApiError(await send('PATCH', url, { isActive }), 400, 'isActive_required');
    }
    assert.equal((await send('PATCH', url, { isActive: false })).statusCode, 200);
  });

  test('participant phones may be numbers', async () => {
    assert.equal((await upsert({ target: 'custom' })).statusCode, 200);
    const url = `/api/v1/reminders/${reminderId}/participants`;
    assert.equal((await send('POST', url, { phones: [Number(phone)] })).statusCode, 200);
    assert.deepEqual(await read(url), { phones: [phone] });
  });

  test('participants must be a list of registered phones; the refusal names the unknown one', async () => {
    assert.equal((await upsert({ target: 'custom' })).statusCode, 200);
    const url = `/api/v1/reminders/${reminderId}/participants`;
    for (const phones of [undefined, null, [], {}, 5]) {
      assertApiError(await send('POST', url, { phones }), 400, 'phones_required');
    }
    assertApiError(await send('POST', url, { phones: [{}] }), 400, 'validation_error');
    const unknown = await send('POST', url, { phones: [phone, 6280000000000] });
    assert.equal(unknown.statusCode, 400);
    assert.deepEqual(unknown.json(), { error: 'unknown_user', phone: '6280000000000' });
  });
});

describe('notifications', () => {
  const notify = async (fields: object) => {
    const res = await send('POST', '/api/v1/notifications', fields);
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };

  test('numbers become text; null options mean "not set"; unknown fields are ignored', async () => {
    const { notification } = await notify({
      phone: Number(phone),
      message: 42,
      topic: null,
      callbackUrl: null,
      idempotencyKey: null,
      priority: null,
      sourceSystem: 'tidak dikenal',
    });
    assert.equal(notification.phone, phone);
    assert.equal(notification.message, '42');
    assert.equal(notification.topic, null);
    assert.equal(notification.callbackUrl, null);
    assert.equal(notification.idempotencyKey, null);
  });

  test('unused recipient selectors may be null, but recipient itself may not', async () => {
    const recipient = { phone: Number(phone), nip: null, menaraPegawaiId: null };
    assert.equal((await notify({ recipient, message: 'x' })).notification.phone, phone);
    for (const wrong of [null, phone]) {
      const res = await send('POST', '/api/v1/notifications', { phone, message: 'x', recipient: wrong });
      assertApiError(res, 400, 'validation_error');
    }
  });

  test('a numeric idempotency key equals the same key as text', async () => {
    const idempotencyKey = Number(phone);
    const first = await notify({ phone, message: 'x', idempotencyKey });
    const again = await notify({ phone, message: 'x', idempotencyKey: String(idempotencyKey) });
    assert.equal(again.deduplicated, true);
    assert.equal(again.notification.id, first.notification.id);
  });

  test('batch items are coerced the same way; items must be a list', async () => {
    const item = { phone: Number(phone), message: 7, idempotencyKey: 7, topic: null, sourceSystem: 'x' };
    const res = await send('POST', '/api/v1/notifications/batch', { items: [item], priority: null });
    assert.equal(res.statusCode, 200, res.body);
    const [result] = res.json().results;
    assert.equal(result.ok, true, res.body);
    assert.equal(result.notification.message, '7');
    assert.equal(result.notification.idempotencyKey, '7');

    assertApiError(await send('POST', '/api/v1/notifications/batch', { items: item }), 400, 'validation_error');
  });
});

describe('users', () => {
  test('create accepts numbers for phone and name', async () => {
    assert.equal((await send('POST', '/api/v1/users', { phone: Number(phone), name: 99 })).statusCode, 200);
    assert.equal((await readUser()).name, '99');
  });

  test('patch coerces known fields and drops protected or unknown ones', async () => {
    const res = await send('PATCH', `/api/v1/users/${phone}`, {
      maxFollowups: '4',
      isActive: 'false',
      hariKerja: ['1', '2'],
      contactTrust: 'verified',
      menaraPegawaiId: 'bukan-dari-klien',
      jabatan: 'x',
    });
    assert.equal(res.statusCode, 200, res.body);
    const user = await readUser();
    assert.equal(user.maxFollowups, 4);
    assert.equal(user.isActive, false);
    assert.deepEqual(user.hariKerja, [1, 2]);
    assert.equal(user.contactTrust, 'cold');
    assert.equal(user.menaraPegawaiId, null);
  });

  test('working days may be a JSON string', async () => {
    assert.equal((await send('PATCH', `/api/v1/users/${phone}`, { hariKerja: '[3,4]' })).statusCode, 200);
    assert.deepEqual((await readUser()).hariKerja, [3, 4]);
  });

  test.each<[object]>([
    [{ reminderPagi: '7:00' }],
    [{ reminderSore: null }],
    [{ hariKerja: [7] }],
    [{ hariKerja: null }],
    [{ maxFollowups: -1 }],
    [{ role: 'owner' }],
    [{ name: {} }],
  ])('patch %j -> 400 validation_error', async (sent) => {
    assertApiError(await sendAsAdmin('PATCH', `/api/v1/users/${phone}`, sent), 400, 'validation_error');
  });

  test('bulk CSV: null counts as missing, a number as text', async () => {
    assertApiError(await send('POST', '/api/v1/users/bulk', { csv: null }), 400, 'csv_required');
    const res = await send('POST', '/api/v1/users/bulk', { csv: 5 });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().summary.skipped, 1);
  });

  test('bulk action accepts one phone instead of a list and ignores extra fields', async () => {
    const bulk = (fields: object) => sendAsAdmin('POST', '/api/v1/users/bulk-action', { action: 'activate', ...fields });
    const res = await bulk({ phones: Number(phone), alasan: 'x' });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { succeeded: [phone], skipped: [] });

    for (const phones of [[], [''], null, [phone, phone], [phone, Number(phone)], undefined]) {
      assertApiError(await bulk({ phones }), 400, 'validation_error');
    }
  });
});

describe('dashboard-only routes', () => {
  test('holiday: text booleans and numeric names', async () => {
    const sent = { date: HOLIDAY, name: 5, isNational: 'true', sumber: 'x' };
    const before = (await read(`/api/v1/holidays?year=${HOLIDAY.slice(0, 4)}`)).counts;
    assert.equal((await sendAsAdmin('POST', '/api/v1/holidays', sent)).statusCode, 200);
    const { holidays, counts } = await read(`/api/v1/holidays?year=${HOLIDAY.slice(0, 4)}`);
    assert.equal(holidays[0].name, '5');
    assert.equal(counts.national, before.national + 1);
    assertApiError(await sendAsAdmin('POST', '/api/v1/holidays', { ...sent, date: 20970102 }), 400, 'validation_error');
  });

  test('leave: numeric phone, null reason; status is not the client\'s to choose', async () => {
    const sent = { phone: Number(phone), startDate: '2097-02-01', endDate: '2097-02-02', reason: null, status: 'pending' };
    assert.equal((await sendAsAdmin('POST', '/api/v1/leaves', sent)).statusCode, 200);
    const [leave] = (await read(`/api/v1/leaves?phone=${phone}`)).leaves;
    assert.equal(leave.reason, 'Cuti');
    assert.equal(leave.status, 'approved');
  });

  test('API key: one scope instead of a list, text booleans', async () => {
    const res = await sendAsAdmin('POST', '/api/v1/api-keys', {
      name: 5,
      scopes: 'read',
      appCode: 'http-contract',
      generateWebhookSecret: 'false',
      keyHash: 'bukan-dari-klien',
    });
    assert.equal(res.statusCode, 200, res.body);
    const { id, name, scopes, hasWebhookSecret } = res.json();
    const patched = await sendAsAdmin('PATCH', `/api/v1/api-keys/${id}`, { name: 6, scopes: 'write', keyHash: 'x' });
    await getPrisma().apiKey.delete({ where: { id } });
    assert.equal(name, '5');
    assert.deepEqual(scopes, ['read']);
    assert.equal(hasWebhookSecret, false);
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(patched.json().key.name, '6');
    assert.deepEqual(patched.json().key.scopes, ['write']);
  });

  test('null text counts as missing; a one-item list counts as its item', async () => {
    const holiday = (fields: object) => sendAsAdmin('POST', '/api/v1/holidays', { date: HOLIDAY, name: 'x', ...fields });
    assertApiError(await holiday({ name: null }), 400, 'date_and_name_required');
    assertApiError(await sendAsAdmin('POST', '/api/v1/holidays', {}), 400, 'date_and_name_required');
    assert.equal((await holiday({ date: [HOLIDAY], name: ['y'], isNational: null })).statusCode, 200);
    const [stored] = (await read(`/api/v1/holidays?year=${HOLIDAY.slice(0, 4)}`)).holidays;
    assert.equal(stored.name, 'y');
    assertApiError(await sendAsAdmin('POST', '/api/v1/leaves', { reason: 'x' }), 400, 'phone_start_end_required');
    assertApiError(await sendAsAdmin('POST', '/api/v1/api-keys', { name: null }), 400, 'name_required');
  });

  test.each<[method: string, url: string, body: unknown]>([
    ['POST', '/api/v1/holidays', null],
    ['POST', '/api/v1/holidays', { date: HOLIDAY, name: {} }],
    ['POST', '/api/v1/holidays', { date: HOLIDAY, name: ['a', 'b'] }],
    ['POST', '/api/v1/holidays', { date: null, name: 'x' }],
    ['POST', '/api/v1/holidays', { date: HOLIDAY, name: 'x', isNational: 'ya' }],
    ['POST', '/api/v1/leaves', { phone, startDate: '2097-02-01', endDate: '' }],
    ['POST', '/api/v1/leaves', { phone, startDate: '2097-02-01', endDate: '2097-02-02', reason: {} }],
    ['POST', '/api/v1/api-keys', { name: 'x', scopes: {} }],
    ['POST', '/api/v1/api-keys', { name: 'x', scopes: [['a', 'b']] }],
    ['POST', '/api/v1/api-keys', { name: 'x', generateWebhookSecret: 'ya' }],
    ['PATCH', '/api/v1/api-keys/http-contract-missing', { appCode: {} }],
    ['PATCH', '/api/v1/api-keys/http-contract-missing', { appCode: ['a'] }],
    ['PATCH', '/api/v1/settings', {}],
    ['PATCH', '/api/v1/settings', { settings: null }],
    ['PATCH', '/api/v1/settings', { settings: [] }],
  ])('%s %s %j -> 400 validation_error', async (method, url, body) => {
    const headers = { ...who.admin.write.headers, 'content-type': 'application/json' };
    const res = await app.inject({ method, url, payload: JSON.stringify(body), cookies: who.admin.cookies, headers });
    assertApiError(res, 400, 'validation_error');
  });

  test('setting values are not coerced; an unknown setting is refused', async () => {
    const patch = (settings: object) => sendAsAdmin('PATCH', '/api/v1/settings', { settings });
    const wrongType = await patch({ 'gateway.maxMessageLength': '4096' });
    assert.equal(wrongType.statusCode, 400);
    assert.equal(wrongType.json().error, 'invalid_setting');
    const unknown = await patch({ 'gateway.tidakAda': 1 });
    assert.equal(unknown.statusCode, 400);
    assert.deepEqual(unknown.json(), { error: 'unknown_setting', key: 'gateway.tidakAda' });
  });
});
