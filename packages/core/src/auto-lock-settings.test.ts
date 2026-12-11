import { describe, expect, test } from 'bun:test';
import type { KeyValueStore } from './key-value-store.js';
import {
  AUTO_LOCK_DURATIONS,
  DEFAULT_AUTO_LOCK_DURATION,
  autoLockMinutes,
  isAutoLockDuration,
  loadAutoLockDuration,
  saveAutoLockDuration,
} from './auto-lock-settings.js';

function memoryStore(): KeyValueStore {
  const map = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => map.get(key) as T | undefined,
    set: async (key: string, value: unknown) => void map.set(key, value),
    clear: async () => map.clear(),
  };
}

describe('auto-lock settings', () => {
  test('defaults to one hour', async () => {
    expect(DEFAULT_AUTO_LOCK_DURATION).toBe('1h');
    expect(await loadAutoLockDuration(memoryStore())).toBe('1h');
  });

  test('round-trips every option', async () => {
    const store = memoryStore();
    for (const duration of AUTO_LOCK_DURATIONS) {
      await saveAutoLockDuration(store, duration);
      expect(await loadAutoLockDuration(store)).toBe(duration);
    }
  });

  test('ignores a corrupt stored value', async () => {
    const store = memoryStore();
    await store.set('arkade:settings:autoLock', '7d');
    expect(await loadAutoLockDuration(store)).toBe('1h');
  });

  test('rejects an unknown value on save', async () => {
    await expect(saveAutoLockDuration(memoryStore(), '7d' as never)).rejects.toThrow();
    expect(isAutoLockDuration('7d')).toBe(false);
  });

  test('maps durations to minutes, forever to null', () => {
    expect(autoLockMinutes('1m')).toBe(1);
    expect(autoLockMinutes('5m')).toBe(5);
    expect(autoLockMinutes('30m')).toBe(30);
    expect(autoLockMinutes('1h')).toBe(60);
    expect(autoLockMinutes('6h')).toBe(360);
    expect(autoLockMinutes('24h')).toBe(1440);
    expect(autoLockMinutes('forever')).toBeNull();
  });
});
