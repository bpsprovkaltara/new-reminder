import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

// HTTP contract (#100): rate limits per client IP, stored in Redis.
const { MAX, LOGIN_MAX } = vi.hoisted(() => {
  process.env.WEB_RATE_LIMIT_MAX = '3';
  process.env.WEB_LOGIN_RATE_MAX = '2';
  delete process.env.WEB_TRUST_PROXY; // default: trust private-network proxies only
  return { MAX: 3, LOGIN_MAX: 2 };
});

import { assertApiError, startWebApp, uniqueClientIp, type WebApp } from './support/web-app';

const PROXY = '10.0.0.9';

let app: WebApp;

beforeAll(async () => {
  app = await startWebApp();
});

afterAll(async () => {
  await app.close();
});

const get = (url: string, remoteAddress: string, forwardedFor?: string) =>
  app.inject({ url, remoteAddress, headers: { 'x-forwarded-for': forwardedFor } });
const login = (remoteAddress: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress });

const assertSeconds = (value: unknown) => {
  const seconds = Number(value);
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, `not 1-60 seconds: ${String(value)}`);
};

describe('global limit', () => {
  test('counts down over all routes together, then answers 429 with Retry-After', async () => {
    const ip = uniqueClientIp();
    const urls = ['/api/v1/users', '/api/v1/reminders', '/health'];
    for (const [i, url] of urls.entries()) {
      const res = await get(url, ip);
      assert.notEqual(res.statusCode, 429, url);
      assert.equal(res.headers['x-ratelimit-limit'], String(MAX));
      assert.equal(res.headers['x-ratelimit-remaining'], String(MAX - 1 - i));
      assertSeconds(res.headers['x-ratelimit-reset']);
      assert.equal(res.headers['retry-after'], undefined);
    }

    const limited = await get('/api/v1/users', ip);
    assertApiError(limited, 429, 'rate_limited'); // before auth: no 401 for this client any more
    assert.equal(limited.headers['x-ratelimit-limit'], String(MAX));
    assert.equal(limited.headers['x-ratelimit-remaining'], '0');
    assertSeconds(limited.headers['x-ratelimit-reset']);
    assertSeconds(limited.headers['retry-after']);
  });

  test('liveness and readiness are never limited and spend nothing', async () => {
    const ip = uniqueClientIp();
    for (let i = 0; i <= MAX; i += 1) {
      for (const url of ['/livez', '/readyz']) {
        const res = await get(url, ip);
        assert.equal(res.statusCode, 200, url);
        assert.equal(res.headers['x-ratelimit-limit'], undefined, url);
      }
    }
    assert.equal((await get('/health', ip)).headers['x-ratelimit-remaining'], String(MAX - 1));
  });
});

describe('login limit', () => {
  test('is stricter, and separate from the global limit', async () => {
    const ip = uniqueClientIp();
    for (let i = 0; i < LOGIN_MAX; i += 1) {
      const res = await login(ip);
      assert.equal(res.statusCode, 400);
      assert.equal(res.headers['x-ratelimit-limit'], String(LOGIN_MAX));
    }
    const limited = await login(ip);
    assertApiError(limited, 429, 'rate_limited');
    assertSeconds(limited.headers['retry-after']);

    assert.equal((await get('/health', ip)).headers['x-ratelimit-remaining'], String(MAX - 1));
  });
});

describe('client IP', () => {
  const exhaust = async (remoteAddress: string, forwardedFor?: string) => {
    for (let i = 0; i < MAX; i += 1) await get('/health', remoteAddress, forwardedFor);
  };

  test('behind the proxy it is the address the proxy appended; a forged entry changes nothing', async () => {
    const ip = uniqueClientIp();
    await exhaust(PROXY, ip);
    assert.equal((await get('/health', PROXY, ip)).statusCode, 429);
    assert.equal((await get('/health', PROXY, `${uniqueClientIp()}, ${ip}`)).statusCode, 429);
    assert.equal((await get('/health', PROXY, uniqueClientIp())).statusCode, 200);
  });

  test('a client that connects directly cannot choose its IP', async () => {
    const ip = uniqueClientIp();
    await exhaust(ip);
    assert.equal((await get('/health', ip, uniqueClientIp())).statusCode, 429);
  });
});

// Last: closing the second instance closes the Redis client both share in this process.
test('two server instances share one budget', async () => {
  const ip = uniqueClientIp();
  for (let i = 0; i < MAX; i += 1) await get('/health', ip);
  const second = await startWebApp();
  try {
    assert.equal((await second.inject({ url: '/health', remoteAddress: ip })).statusCode, 429);
  } finally {
    await second.close();
  }
});
