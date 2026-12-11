import type { KeyValueStore } from './key-value-store.js';

const STORAGE_KEY = 'arkade:settings:autoLock';

// How long the wallet stays unlocked without activity. 'forever' only drops
// the inactivity timer (shown as "Until browser closes"): the unlocked key
// lives in memory, so closing the browser, reloading the extension or tab,
// or the OS discarding the tab still locks it.
export const AUTO_LOCK_DURATIONS = ['1m', '5m', '30m', '1h', '6h', '24h', 'forever'] as const;
export type AutoLockDuration = (typeof AUTO_LOCK_DURATIONS)[number];

export const DEFAULT_AUTO_LOCK_DURATION: AutoLockDuration = '1h';

const MINUTES: Record<AutoLockDuration, number | null> = {
  '1m': 1,
  '5m': 5,
  '30m': 30,
  '1h': 60,
  '6h': 6 * 60,
  '24h': 24 * 60,
  forever: null,
};

export function isAutoLockDuration(value: unknown): value is AutoLockDuration {
  return typeof value === 'string' && (AUTO_LOCK_DURATIONS as readonly string[]).includes(value);
}

// Null means never lock on inactivity.
export function autoLockMinutes(duration: AutoLockDuration): number | null {
  return MINUTES[duration];
}

export async function loadAutoLockDuration(store: KeyValueStore): Promise<AutoLockDuration> {
  const stored = await store.get<unknown>(STORAGE_KEY);
  return isAutoLockDuration(stored) ? stored : DEFAULT_AUTO_LOCK_DURATION;
}

export async function saveAutoLockDuration(store: KeyValueStore, duration: AutoLockDuration): Promise<void> {
  if (!isAutoLockDuration(duration)) throw new Error(`Invalid auto-lock duration: ${String(duration)}`);
  await store.set(STORAGE_KEY, duration);
}
