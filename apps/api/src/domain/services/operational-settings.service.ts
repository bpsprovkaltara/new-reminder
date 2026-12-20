import type { PrismaClient } from '@prisma/client';
import { getPrisma } from '../infra/prisma';
import { getRedisConnection, REDIS_KEY_PREFIX } from '../infra/redis';
import { logger as rootLogger } from '../logger';
import {
  defaultSettings,
  isSettingKey,
  SettingValidationError,
  settingDef,
  SETTING_DEFS,
  type OperationalSettings,
  type SettingKey,
} from './operational-settings.registry';

const logger = rootLogger.child({ module: 'operational-settings' });

/** `settings` rows owned by this service share a prefix so they never collide with legacy keys. */
const DB_KEY_PREFIX = 'ops.';
/** Bumped (INCR) on every save; every process compares it to the version of its cache. */
const VERSION_KEY = `${REDIS_KEY_PREFIX}operational-settings:version`;
const REDIS_TIMEOUT_MS = 750;

export type SettingsSnapshot = {
  values: OperationalSettings;
  version: string | null;
  loadedAt: number;
};

export type SettingsStoreOptions = {
  /** Minimum gap between Redis version checks. Bounds how stale a process can be. */
  revalidateMs?: number;
  /** Hard ceiling on cache age even when Redis cannot be reached. */
  maxAgeMs?: number;
  prisma?: () => PrismaClient;
};

export type SettingsUpdateResult = {
  changedKeys: SettingKey[];
  /** Display-safe before/after values; secret keys are redacted. */
  changes: Record<string, { from: unknown; to: unknown }>;
};

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('redis_timeout')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Typed Live Operational Settings backed by the PostgreSQL `settings` table. Each process keeps an
 * in-memory snapshot; a Redis version counter tells `web`, `scheduler` and `worker` when another
 * process saved a change so they reload within `revalidateMs` without restarting. Environment values
 * stay the fallback for any key nobody has saved, and for a database that cannot be read.
 */
export function createOperationalSettingsStore(options: SettingsStoreOptions = {}) {
  const revalidateMs = options.revalidateMs ?? 2_000;
  const maxAgeMs = options.maxAgeMs ?? 30_000;
  const prismaFn = options.prisma ?? getPrisma;

  let cache: SettingsSnapshot | null = null;
  let lastCheckAt = 0;
  let inflight: Promise<SettingsSnapshot> | null = null;

  async function readVersion(): Promise<string | null | undefined> {
    try {
      return await withTimeout(getRedisConnection().get(VERSION_KEY), REDIS_TIMEOUT_MS);
    } catch {
      return undefined; // Redis unreachable: callers fall back to the max-age reload.
    }
  }

  async function loadFromDatabase(version: string | null): Promise<SettingsSnapshot> {
    const values = defaultSettings() as Record<string, unknown>;
    const rows = await prismaFn().setting.findMany({ where: { key: { startsWith: DB_KEY_PREFIX } } });
    for (const row of rows) {
      const key = row.key.slice(DB_KEY_PREFIX.length);
      if (!isSettingKey(key)) continue;
      try {
        values[key] = settingDef(key).parse(key, JSON.parse(row.value));
      } catch {
        logger.warn({ key }, '[Settings] stored value is invalid; using the default');
      }
    }
    return { values: values as OperationalSettings, version, loadedAt: Date.now() };
  }

  async function refresh(): Promise<SettingsSnapshot> {
    const now = Date.now();
    lastCheckAt = now;
    const version = await readVersion();
    const fresh = cache !== null && now - cache.loadedAt < maxAgeMs;
    if (cache && fresh && (version === undefined || version === cache.version)) return cache;
    try {
      cache = await loadFromDatabase(version ?? null);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'SETTINGS_LOAD_FAILED';
      logger.warn({ code }, '[Settings] load failed; using the last known values or environment defaults');
      cache ??= { values: defaultSettings(), version: version ?? null, loadedAt: Date.now() };
      // Retry soon rather than hammering a database that is down.
      cache = { ...cache, loadedAt: Date.now() - maxAgeMs + revalidateMs };
    }
    return cache;
  }

  async function snapshot(): Promise<SettingsSnapshot> {
    if (cache && Date.now() - lastCheckAt < revalidateMs) return cache;
    inflight ??= refresh().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    async getAll(): Promise<OperationalSettings> {
      return (await snapshot()).values;
    },

    async get<K extends SettingKey>(key: K): Promise<OperationalSettings[K]> {
      return (await snapshot()).values[key];
    },

    /** Drop the local snapshot so the next read goes to the database. */
    invalidateLocal(): void {
      cache = null;
      lastCheckAt = 0;
    },

    /**
     * Validate and persist a partial update, then notify every process through Redis.
     * Throws {@link SettingValidationError} for an unknown key or a bad value; nothing is written then.
     */
    async update(patch: Record<string, unknown>): Promise<SettingsUpdateResult> {
      const parsed = new Map<SettingKey, unknown>();
      for (const [key, raw] of Object.entries(patch)) {
        if (!isSettingKey(key)) throw new SettingValidationError(key, 'unknown_setting');
        const def = settingDef(key);
        const value = def.parse(key, raw);
        await def.validateAsync?.(key, value);
        parsed.set(key, value);
      }
      const before = (await this.getAll()) as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...before };
      for (const [key, value] of parsed) merged[key] = value;
      const globalMin = Number(merged['antiBan.globalMinDelayMs']);
      const globalMax = Number(merged['antiBan.globalMaxDelayMs']);
      if (Number.isFinite(globalMin) && Number.isFinite(globalMax) && globalMax < globalMin) {
        throw new SettingValidationError(
          'antiBan.globalMaxDelayMs',
          'must be greater than or equal to antiBan.globalMinDelayMs',
        );
      }
      const changedKeys: SettingKey[] = [];
      const changes: SettingsUpdateResult['changes'] = {};
      const redact = (key: SettingKey, value: unknown): unknown => {
        const def = settingDef(key);
        return def.secret ? (def.describe ? def.describe(value) : '[redacted]') : value;
      };
      for (const [key, value] of parsed) {
        if (JSON.stringify(before[key]) === JSON.stringify(value)) continue;
        changedKeys.push(key);
        changes[key] = { from: redact(key, before[key]), to: redact(key, value) };
      }
      if (changedKeys.length === 0) return { changedKeys, changes };

      const prisma = prismaFn();
      await prisma.$transaction(
        changedKeys.map((key) =>
          prisma.setting.upsert({
            where: { key: `${DB_KEY_PREFIX}${key}` },
            create: { key: `${DB_KEY_PREFIX}${key}`, value: JSON.stringify(parsed.get(key)) },
            update: { value: JSON.stringify(parsed.get(key)) },
          }),
        ),
      );
      try {
        await withTimeout(getRedisConnection().incr(VERSION_KEY), REDIS_TIMEOUT_MS);
      } catch {
        // Other processes still reload within maxAgeMs; saving must not fail on a Redis blip.
        logger.warn('[Settings] could not publish the settings version; peers reload on their max-age timer');
      }
      this.invalidateLocal();
      return { changedKeys, changes };
    },
  };
}

export type OperationalSettingsStore = ReturnType<typeof createOperationalSettingsStore>;

/** Process-wide store used by `web`, `scheduler` and `worker` code paths. */
export const operationalSettings: OperationalSettingsStore = createOperationalSettingsStore();

/** Admin-facing view: plain values for ordinary keys, `configured` + redacted hint for secret keys. */
export function toAdminView(values: OperationalSettings): {
  settings: Record<string, unknown>;
  secrets: Record<string, { configured: boolean; hint: string }>;
} {
  const settings: Record<string, unknown> = {};
  const secrets: Record<string, { configured: boolean; hint: string }> = {};
  for (const key of Object.keys(SETTING_DEFS) as SettingKey[]) {
    const def = settingDef(key);
    const value = values[key];
    if (def.secret) {
      secrets[key] = { configured: Boolean(value), hint: def.describe ? def.describe(value) : '' };
    } else {
      settings[key] = value;
    }
  }
  return { settings, secrets };
}
