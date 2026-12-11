// Alarms survive MV3 service-worker suspension; setTimeout would not.

export const AUTO_LOCK_ALARM_NAME = 'arkade-auto-lock';

// Chrome stops a worker after ~30s without events, and the unlocked wallet
// lives only in its memory. Any extension API call resets that idle timer.
const KEEP_ALIVE_INTERVAL_MS = 20_000;

type TimerHandle = ReturnType<typeof globalThis.setInterval>;

interface AutoLockDependencies {
  createAlarm(name: string, delayInMinutes: number): void;
  clearAlarm(name: string): void;
  getAlarm(name: string): Promise<unknown>;
  setInterval(callback: () => void, delay: number): TimerHandle;
  clearInterval(handle: TimerHandle): void;
}

export function createAutoLockController(dependencies: AutoLockDependencies): {
  // Null minutes: never lock on inactivity, only keep the worker alive.
  schedule: (minutes: number | null) => void;
  cancel: () => void;
} {
  let keepAliveTimer: TimerHandle | null = null;
  // Set while unlocked with no auto-lock alarm ('forever').
  let keepAliveIndefinitely = false;

  function stopKeepAlive(): void {
    if (!keepAliveTimer) return;
    dependencies.clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }

  // A pending auto-lock alarm means the wallet is unlocked. Checking for it is
  // itself the API call that keeps the worker alive, and once it has fired or
  // been cleared the worker is allowed to stop again - unless the wallet is
  // set to stay unlocked indefinitely, which only cancel() ends.
  function keepWorkerAliveUntilAutoLock(): void {
    if (keepAliveTimer) return;
    keepAliveTimer = dependencies.setInterval(() => {
      void dependencies.getAlarm(AUTO_LOCK_ALARM_NAME).then((autoLockPending) => {
        if (!autoLockPending && !keepAliveIndefinitely) stopKeepAlive();
      });
    }, KEEP_ALIVE_INTERVAL_MS);
  }

  return {
    schedule: (minutes) => {
      keepAliveIndefinitely = minutes === null;
      if (minutes === null) dependencies.clearAlarm(AUTO_LOCK_ALARM_NAME);
      else dependencies.createAlarm(AUTO_LOCK_ALARM_NAME, minutes);
      keepWorkerAliveUntilAutoLock();
    },
    cancel: () => {
      keepAliveIndefinitely = false;
      stopKeepAlive();
      dependencies.clearAlarm(AUTO_LOCK_ALARM_NAME);
    },
  };
}

const autoLock = createAutoLockController({
  createAlarm: (name, delayInMinutes) => browser.alarms.create(name, { delayInMinutes }),
  clearAlarm: (name) => void browser.alarms.clear(name),
  getAlarm: (name) => browser.alarms.get(name),
  setInterval: (callback, delay) => globalThis.setInterval(callback, delay),
  clearInterval: (handle) => globalThis.clearInterval(handle),
});

export function scheduleAutoLock(minutes: number | null): void {
  autoLock.schedule(minutes);
}

export function cancelAutoLock(): void {
  autoLock.cancel();
}
