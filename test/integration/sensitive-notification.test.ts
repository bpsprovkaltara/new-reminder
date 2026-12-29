import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';

vi.hoisted(() => {
  process.env.THROTTLE_PROFILE = 'trusted';
  process.env.THROTTLE_MIN_MS_TRUSTED = '0';
  process.env.THROTTLE_JITTER_MS_TRUSTED = '0';
  process.env.THROTTLE_MIN_MS = '0';
  process.env.THROTTLE_JITTER_MS = '0';
  process.env.OUTBOUND_MIN_DELAY_MS = '0';
});

import * as db from '../../src/db/database';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { _test as waTest } from '../../src/modules/whatsapp';
import { closeNotificationQueue, getNotificationQueue, startNotificationWorker } from '../../src/queues/notification-queue';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import { buildWebApp, type WebApp } from './support/web-app';

const RUN = Date.now();
const KEY = `nrk_sensitive_${RUN}_0000000000000000`;
const PHONE = `62813${String(RUN).slice(-8)}`;
const HIDDEN = '[isi pesan disembunyikan]';
const CODE = '804271';

let app: WebApp;
let keyId: string;
let sent: string[] = [];

beforeAll(async () => {
  await db.connect();
  app = await buildWebApp();
  await db.upsertUser(PHONE, 'Sensitive User', 'user');
  const key = await getPrisma().apiKey.create({
    data: { name: 'sensitive', keyPrefix: KEY.slice(0, 12), keyHash: hashApiKey(KEY), scopes: ['read', 'write'] },
  });
  keyId = key.id;
  waTest.setIsReady(true);
  // The worker below would also take what earlier test files left in the queue.
  await getNotificationQueue().obliterate({ force: true });
});

beforeEach(async () => {
  sent = [];
  waTest.setSendMessageOverride(async (_phone, text) => {
    sent.push(String(text));
    return { key: { id: `wa-sensitive-${RUN}-${sent.length}` } };
  });
});

afterAll(async () => {
  waTest.setSendMessageOverride(null);
  await getPrisma().adminAuditLog.deleteMany({ where: { actorApiKeyId: keyId } });
  await getPrisma().user.deleteMany({ where: { phone: PHONE } });
  await getPrisma().apiKey.delete({ where: { id: keyId } });
  await app.close();
  await closeNotificationQueue();
  await closeRedis();
  await db.close();
});

const post = async (path: string, payload: object) => {
  const res = await app.inject({ method: 'POST', url: `/api/v1/notifications${path}`, headers: { 'x-api-key': KEY }, payload });
  expect(res.statusCode).toBe(200);
  return res;
};

const jobOf = async (id: string) => {
  const jobs = await getNotificationQueue().getJobs();
  return jobs.find((job) => job?.data.notificationId === id);
};

/** The real worker takes the job from Redis. */
async function deliver(id: string, status: 'SENT' | 'FAILED') {
  startNotificationWorker();
  await vi.waitFor(async () => expect((await db.getNotification(id))?.status).toBe(status), { timeout: 10_000 });
  // Waits for the job in hand, so its removal is done.
  await closeNotificationQueue();
}

const message = `Kode masuk: ${CODE}`;
const fields = () => ({ phone: PHONE, message, priority: 'urgent', idempotencyKey: crypto.randomUUID() });

test('a sensitive text reaches WhatsApp and nothing else keeps it', async () => {
  const payload = { ...fields(), sensitive: true };
  const res = await post('', payload);
  const { id } = res.json().notification;
  expect(res.json().notification.message).toBe(HIDDEN);
  expect((await jobOf(id))?.data.message).toContain(CODE);

  await deliver(id, 'SENT');

  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(CODE);
  expect(await jobOf(id)).toBeUndefined();
  const again = await post('', payload);
  const list = await app.inject({ method: 'GET', url: `/api/v1/notifications?phone=${PHONE}`, headers: { 'x-api-key': KEY } });
  const stored = [await db.getNotification(id), await getPrisma().adminAuditLog.findMany({ where: { targetId: id } })];
  expect(again.json().deduplicated).toBe(true);
  expect(list.json().items).toHaveLength(1);
  expect(JSON.stringify([res.json(), again.json(), list.json(), stored])).not.toContain(CODE);
});

test('Redis drops a sensitive text that could not be sent', async () => {
  waTest.setSendMessageOverride(async () => null);
  const { id } = (await post('', { ...fields(), sensitive: true })).json().notification;
  await deliver(id, 'FAILED');
  expect(await jobOf(id)).toBeUndefined();
});

test('a batch hides every item unless the item says otherwise', async () => {
  const items = [fields(), { ...fields(), sensitive: false }];
  const { results } = (await post('/batch', { sensitive: true, items })).json();
  expect(results[0].notification.message).toBe(HIDDEN);
  expect(results[1].notification.message).toContain(CODE);
  for (const { notification } of results) await (await jobOf(notification.id))?.remove();
});

test('an ordinary message is kept as before', async () => {
  const { id, message: stored } = (await post('', fields())).json().notification;
  expect(stored).toContain(CODE);
  await deliver(id, 'SENT');
  expect((await jobOf(id))?.data.message).toContain(CODE);
});
