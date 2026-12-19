import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { useAutoRenewWatch } from './useAutoRenewWatch.js';

const START = new Date('2026-01-01T00:00:00Z').getTime();
const MINUTE = 60_000;
const RECHECK_MS = 1;

let scope: EffectScope;

beforeEach(() => {
  setSystemTime(new Date(START));
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
  setSystemTime();
});

function setup(initiallyNeeded: boolean) {
  const needsRenewal = ref(initiallyNeeded);
  let rechecks = 0;
  const { autoRenewStuck } = scope.run(() =>
    useAutoRenewWatch(needsRenewal, async () => { rechecks++; }, RECHECK_MS),
  )!;
  const waitForRecheck = async () => {
    const before = rechecks;
    while (rechecks === before) await new Promise((resolve) => setTimeout(resolve, RECHECK_MS));
  };
  const setNeeded = async (needed: boolean) => {
    needsRenewal.value = needed;
    await nextTick();
  };
  return { autoRenewStuck, waitForRecheck, setNeeded, rechecks: () => rechecks };
}

const goToMinute = (minute: number) => setSystemTime(new Date(START + minute * MINUTE));
const letTimersRun = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('useAutoRenewWatch', () => {
  test('is stuck only once renewal has been needed for the grace period', async () => {
    const { autoRenewStuck, waitForRecheck } = setup(true);
    goToMinute(4);
    await waitForRecheck();
    expect(autoRenewStuck.value).toBe(false);
    goToMinute(5);
    await waitForRecheck();
    expect(autoRenewStuck.value).toBe(true);
  });

  test('a failed attempt that hid the coin for a moment does not restart the wait', async () => {
    const { autoRenewStuck, waitForRecheck, setNeeded } = setup(true);
    goToMinute(4);
    await setNeeded(false);
    await waitForRecheck();
    await setNeeded(true);
    goToMinute(5);
    await waitForRecheck();
    expect(autoRenewStuck.value).toBe(true);
  });

  test('is not stuck while the coin is out of the list', async () => {
    const { autoRenewStuck, waitForRecheck, setNeeded } = setup(true);
    goToMinute(6);
    await waitForRecheck();
    await setNeeded(false);
    expect(autoRenewStuck.value).toBe(false);
  });

  test('a coin that stays away counts as renewed: rechecks end and a later one waits from zero', async () => {
    const { autoRenewStuck, setNeeded, rechecks } = setup(true);
    await setNeeded(false);
    goToMinute(5);
    await letTimersRun();
    const rechecksWhenDone = rechecks();
    await letTimersRun();
    expect(rechecks()).toBe(rechecksWhenDone);

    await setNeeded(true);
    expect(autoRenewStuck.value).toBe(false);
  });

  test('never rechecks when nothing needs renewal', async () => {
    const { rechecks } = setup(false);
    await letTimersRun();
    expect(rechecks()).toBe(0);
  });
});
