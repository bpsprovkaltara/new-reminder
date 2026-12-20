import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.HOLIDAY_API_URL = 'http://test.local/api';
  process.env.HOLIDAY_API_TIMEOUT_MS = '500';
  process.env.HOLIDAY_API_RETRY_MAX = '3';
  process.env.HOLIDAY_API_RETRY_BASE_MS = '1';
});

import { fetchHolidaysForYear } from '../../src/services/holiday-sync.service';
import { operationalSettings } from '../../src/services/operational-settings.service';

type FetchImpl = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function withFetch<T>(impl: FetchImpl, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('fetchHolidaysForYear: parses valid items and drops invalid', async () => {
  await withFetch(
    async () =>
      jsonResponse([
        { date: '2026-01-01', summary: 'Tahun Baru' },
        { date: 'bad-date', summary: 'X' },
        { date: '2026-05-01', summary: '   ' },
        { date: '2026-12-25', summary: 'Natal' },
      ]),
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], { date: '2026-01-01', name: 'Tahun Baru' });
      assert.deepEqual(rows[1], { date: '2026-12-25', name: 'Natal' });
    },
  );
});

test('fetchHolidaysForYear: accepts name field and skips non-national when flagged', async () => {
  await withFetch(
    async () =>
      jsonResponse([
        { date: '2026-01-01', name: 'Tahun Baru', is_national_holiday: true },
        { date: '2026-02-16', name: 'Cuti Bersama', is_national_holiday: false },
        { date: '2026-05-01', name: 'Hari Buruh', is_national_holiday: true },
      ]),
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], { date: '2026-01-01', name: 'Tahun Baru' });
      assert.deepEqual(rows[1], { date: '2026-05-01', name: 'Hari Buruh' });
    },
  );
});

test('fetchHolidaysForYear: retries on 5xx then succeeds', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      if (calls < 3) return new Response('boom', { status: 503 });
      return jsonResponse([{ date: '2026-08-17', summary: 'Kemerdekaan' }]);
    },
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.equal(calls, 3);
      assert.equal(rows.length, 1);
    },
  );
});

test('fetchHolidaysForYear: fail-fast on 4xx (non-429)', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      return new Response('nope', { status: 404 });
    },
    async () => {
      await assert.rejects(() => fetchHolidaysForYear(2026), /HTTP 404/);
      assert.equal(calls, 1);
    },
  );
});

test('fetchHolidaysForYear: rejects non-array body', async () => {
  await withFetch(
    async () => jsonResponse({ not: 'array' }),
    async () => {
      await assert.rejects(() => fetchHolidaysForYear(2026), /not an array/);
    },
  );
});

test('fetchHolidaysForYear: retries on network error then gives up', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      throw new Error('econnreset');
    },
    async () => {
      await assert.rejects(() => fetchHolidaysForYear(2026), /econnreset/);
      assert.equal(calls, 3);
    },
  );
});

test('fetchHolidaysForYear: uses live externalSync.holidayApiUrl setting when available', async () => {
  const spy = vi
    .spyOn(operationalSettings, 'get')
    .mockResolvedValue('https://holidays.custom.example/api' as never);
  let requestedUrl = '';
  try {
    await withFetch(
      async (url) => {
        requestedUrl = String(url);
        return jsonResponse([{ date: '2026-08-17', name: 'Kemerdekaan' }]);
      },
      async () => {
        const rows = await fetchHolidaysForYear(2026);
        assert.equal(requestedUrl, 'https://holidays.custom.example/api?year=2026');
        assert.equal(rows.length, 1);
      },
    );
  } finally {
    spy.mockRestore();
  }
});
