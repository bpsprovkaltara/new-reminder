import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.HOLIDAY_API_URL = 'http://test.local/api';
  process.env.HOLIDAY_API_TIMEOUT_MS = '500';
  process.env.HOLIDAY_API_RETRY_MAX = '2';
  process.env.HOLIDAY_API_RETRY_BASE_MS = '1';
  process.env.HOLIDAY_SYNC_REQUIRE_ALL_YEARS = 'false';
  process.env.HOLIDAY_SYNC_ENABLED = 'true';
  process.env.HOLIDAY_SYNC_MAX_AGE_HOURS = '24';
});

import { getPrisma } from '../../src/infra/prisma';
import {
  fetchHolidaysForYear,
  getLastSuccessAt,
  syncIfStale,
  syncNationalHolidays,
} from '../../src/services/holiday-sync.service';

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

beforeEach(() => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.holiday = {
    deleteMany: async () => ({ count: 0 }),
    createMany: async () => ({ count: 1 }),
    count: async ({ where }: { where?: { isNational?: boolean } }) =>
      where?.isNational === false ? 0 : 2,
  };
  prisma.$transaction = async (ops: Array<Promise<unknown>>) => {
    for (const op of ops) await op;
  };
  prisma.setting = {
    upsert: async () => ({}),
    findUnique: async () => null,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('fetchHolidaysForYear retries 429 then succeeds', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      if (calls === 1) return new Response('rate', { status: 429 });
      return jsonResponse([{ date: '2026-01-01', name: 'Tahun Baru' }]);
    },
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.equal(calls, 2);
      assert.equal(rows.length, 1);
    },
  );
});

test('syncNationalHolidays commits partial year when not requiring all', async () => {
  let replaceCalled = false;
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.holiday.deleteMany = async () => {
    replaceCalled = true;
    return { count: 0 };
  };

  await withFetch(
    async (url) => {
      const year = new URL(url.toString()).searchParams.get('year');
      if (year === String(new Date().getFullYear())) {
        return jsonResponse([{ date: '2026-12-25', name: 'Natal' }]);
      }
      return new Response('down', { status: 503 });
    },
    async () => {
      const result = await syncNationalHolidays();
      assert.equal(result.committed, true);
      assert.equal(replaceCalled, true);
      assert.equal(result.errors.length, 1);
      assert.equal(result.ok, false);
    },
  );
});

test('getLastSuccessAt returns null on missing or invalid setting', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.setting.findUnique = async () => null;
  assert.equal(await getLastSuccessAt(), null);
  prisma.setting.findUnique = async () => ({ value: 'not-a-date' });
  assert.equal(await getLastSuccessAt(), null);
});

test('syncIfStale returns null when data is fresh', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  const recent = new Date().toISOString();
  prisma.setting.findUnique = async () => ({ value: recent });
  prisma.holiday.count = async () => 5;
  const result = await syncIfStale();
  assert.equal(result, null);
});

test('syncIfStale runs when national holiday table is empty', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.setting.findUnique = async () => ({ value: new Date().toISOString() });
  prisma.holiday.count = async ({ where }: { where?: { isNational?: boolean } }) =>
    where?.isNational === true ? 0 : 0;

  await withFetch(
    async () => jsonResponse([{ date: '2026-08-17', name: 'RI' }]),
    async () => {
      const result = await syncIfStale();
      assert.ok(result);
      assert.equal(result!.committed, true);
    },
  );
});

test('fetchHolidaysForYear keeps summary names and drops invalid rows', async () => {
  await withFetch(
    async () =>
      jsonResponse([
        { date: '2026-01-01', summary: '  Tahun Baru  ' },
        { date: 'bad', name: 'skip-date' },
        { date: '2026-01-02', name: '' },
        { date: '2026-01-03', name: 'regional', is_national_holiday: false },
        { date: '2026-05-01', name: 'Buruh', is_national_holiday: true },
      ]),
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.deepEqual(rows, [
        { date: '2026-01-01', name: 'Tahun Baru' },
        { date: '2026-05-01', name: 'Buruh' },
      ]);
    },
  );
});

test('fetchHolidaysForYear rejects a non-array body and a 400', async () => {
  await withFetch(
    async () => jsonResponse({ error: 'nope' }),
    async () => {
      await assert.rejects(() => fetchHolidaysForYear(2026), /not an array/);
    },
  );
  await withFetch(
    async () => new Response('no', { status: 400, statusText: 'Bad Request' }),
    async () => {
      await assert.rejects(() => fetchHolidaysForYear(2026), /HTTP 400/);
    },
  );
});

test('fetchHolidaysForYear retries a thrown fetch then succeeds', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      if (calls === 1) throw new Error('network');
      return jsonResponse([{ date: '2026-12-25', name: 'Natal' }]);
    },
    async () => {
      const rows = await fetchHolidaysForYear(2026);
      assert.equal(calls, 2);
      assert.equal(rows[0]?.name, 'Natal');
    },
  );
});

test('getLastSuccessAt returns null when settings lookup throws', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.setting.findUnique = async () => {
    throw new Error('db-down');
  };
  assert.equal(await getLastSuccessAt(), null);
});

test('syncIfStale stays quiet when the holiday count check throws', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.setting.findUnique = async () => ({ value: new Date().toISOString() });
  prisma.holiday.count = async () => {
    throw new Error('count-down');
  };
  assert.equal(await syncIfStale(), null);
});

test('syncNationalHolidays still commits when last_success_at upsert fails', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.setting.upsert = async () => {
    throw new Error('upsert-down');
  };
  prisma.holiday.count = async ({ where }: { where?: { isNational?: boolean } }) =>
    where?.isNational === false ? 1 : 3;
  await withFetch(
    async () => jsonResponse([{ date: '2026-08-17', name: 'RI' }]),
    async () => {
      const result = await syncNationalHolidays();
      assert.equal(result.committed, true);
    },
  );
});