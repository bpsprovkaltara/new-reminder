import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { describeIntegration } from './support/real-deps';

import { closeRedis, duplicateRedis } from '../../src/infra/redis';

describeIntegration('Redis duplicate connections', () => {
  test('koneksi yang reconnect setelah putus sesaat tetap ditutup oleh closeRedis', { timeout: 10_000 }, async (t) => {
    const conn = duplicateRedis();
    // A leaked socket would keep the test process alive; drop it so a failure ends cleanly.
    t.after(() => conn.disconnect());
    await conn.ping();

    // Transient drop: ioredis emits 'close' and then reconnects on its own.
    conn.stream.destroy();
    await once(conn, 'ready');

    await closeRedis();
    assert.equal(conn.status, 'end', 'closeRedis harus menutup koneksi yang sudah reconnect');
  });
});
