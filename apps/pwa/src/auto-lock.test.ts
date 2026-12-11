import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { WalletClient } from '@inscrib3/core';
import type { AutoLockDuration, WalletClientEvent } from '@inscrib3/core';
import { lockTimeouts, setupAutoLock } from './auto-lock.js';

// Just enough of window and document for setupAutoLock's listeners. Installed
// per test only: test files share one process, and Vue reads a global document.
let visibilityListener: (() => void) | null = null;
const fakeDocument = {
  hidden: false,
  addEventListener: (_: string, fn: () => void) => (visibilityListener = fn),
  removeEventListener: () => (visibilityListener = null),
};
const pageGlobals = globalThis as unknown as { document?: unknown; window?: unknown };

function fakeClient(duration: AutoLockDuration = '1h') {
  const state = { locks: 0 };
  let listener: ((event: WalletClientEvent, data?: unknown) => void) | null = null;
  const client = {
    isUnlocked: async () => true,
    lock: async () => void state.locks++,
    getAutoLockDuration: async () => duration,
    onEvent: (cb: typeof listener) => ((listener = cb), () => (listener = null)),
  } as unknown as WalletClient;
  const changeDuration = (next: AutoLockDuration) => listener?.('autoLockChanged', next);
  return { client, state, changeDuration };
}

function setHidden(hidden: boolean): void {
  fakeDocument.hidden = hidden;
  visibilityListener?.();
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('PWA auto-lock', () => {
  let teardown: () => void = () => {};
  beforeEach(() => {
    pageGlobals.document = fakeDocument;
    pageGlobals.window = { addEventListener() {}, removeEventListener() {} };
    setSystemTime(new Date('2026-10-23T12:00:00Z'));
  });
  afterEach(() => {
    teardown();
    setSystemTime();
    fakeDocument.hidden = false;
    delete pageGlobals.document;
    delete pageGlobals.window;
  });

  // Regression: on mobile the 2-minute timer never fires while hidden, and
  // coming back cleared it, so the wallet reopened unlocked hours later.
  test('locks on return when it was hidden longer than the background limit, even if no timer fired', async () => {
    const { client, state } = fakeClient();
    teardown = setupAutoLock(client);
    setHidden(true);
    setSystemTime(new Date('2026-10-23T15:00:00Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(1);
  });

  test('a quick tab switch does not lock', async () => {
    const { client, state } = fakeClient();
    teardown = setupAutoLock(client);
    setHidden(true);
    setSystemTime(new Date('2026-10-23T12:00:30Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(0);
  });

  test('locks on return when idle time before and while hidden adds up past the idle limit', async () => {
    const { client, state } = fakeClient();
    teardown = setupAutoLock(client);
    setSystemTime(new Date('2026-10-23T12:59:30Z'));
    setHidden(true);
    setSystemTime(new Date('2026-10-23T13:00:30Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(1);
  });

  test('a short duration locks a backgrounded wallet at that duration', async () => {
    const { client, state } = fakeClient('1m');
    teardown = setupAutoLock(client);
    await flush();
    setHidden(true);
    setSystemTime(new Date('2026-10-23T12:01:01Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(1);
  });

  test('24h keeps a backgrounded wallet unlocked for hours', async () => {
    const { client, state } = fakeClient('24h');
    teardown = setupAutoLock(client);
    await flush();
    setHidden(true);
    setSystemTime(new Date('2026-10-23T20:00:00Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(0);
  });

  test('forever never locks on its own', async () => {
    const { client, state } = fakeClient('forever');
    teardown = setupAutoLock(client);
    await flush();
    setHidden(true);
    setSystemTime(new Date('2026-11-23T12:00:00Z'));
    setHidden(false);
    await flush();
    expect(state.locks).toBe(0);
  });

  test('a changed duration applies without reloading', async () => {
    const { client, state, changeDuration } = fakeClient('forever');
    teardown = setupAutoLock(client);
    await flush();
    changeDuration('5m');
    setSystemTime(new Date('2026-10-23T12:06:00Z'));
    setHidden(true);
    setHidden(false);
    await flush();
    expect(state.locks).toBe(1);
  });
});

describe('PWA lock timeouts', () => {
  test('up to the default, backgrounding still locks after 2 minutes', () => {
    expect(lockTimeouts('1m')).toEqual({ idleMs: 60_000, backgroundMs: 60_000 });
    expect(lockTimeouts('30m')).toEqual({ idleMs: 1_800_000, backgroundMs: 120_000 });
    expect(lockTimeouts('1h')).toEqual({ idleMs: 3_600_000, backgroundMs: 120_000 });
  });

  test('longer durations cover background time too; forever has no timeout', () => {
    expect(lockTimeouts('6h')).toEqual({ idleMs: 21_600_000, backgroundMs: 21_600_000 });
    expect(lockTimeouts('forever')).toEqual({ idleMs: null, backgroundMs: null });
  });
});
