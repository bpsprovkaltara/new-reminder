import { describe, test, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { closeRedis, duplicateRedis } from '../../src/infra/redis';

describe('Redis duplicate connections', () => {
  test('koneksi yang reconnect setelah putus sesaat tetap ditutup oleh closeRedis', { timeout: 10_000 }, async () => {
    const conn = duplicateRedis();
    // A leaked socket would keep the test process alive; drop it so a failure ends cleanly.
    onTestFinished(() => conn.disconnect());
    await conn.ping();

    // Transient drop: ioredis emits 'close' and then reconnects on its own.
    conn.stream.destroy();
    await once(conn, 'ready');

    await closeRedis();
    assert.equal(conn.status, 'end', 'closeRedis harus menutup koneksi yang sudah reconnect');
  });
});
