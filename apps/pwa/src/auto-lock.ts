import {
  autoLockMinutes,
  DEFAULT_AUTO_LOCK_DURATION,
  isAutoLockDuration,
  type AutoLockDuration,
  type WalletClient,
} from '@inscrib3/core';

// Locks after the chosen inactivity time, and a while after being backgrounded
// (not instantly, so a quick tab switch doesn't lock). A PWA has no background
// process.
const BACKGROUND_LOCK_MS = 2 * 60 * 1000;
// Up to the default (1h) a backgrounded wallet still locks after 2 minutes.
// Choosing longer is an explicit opt-out: the chosen time then covers
// background time too, and 'forever' never locks on its own.
const BACKGROUND_LOCK_CAP_UP_TO_MS = 60 * 60 * 1000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;

interface LockTimeouts {
  idleMs: number | null;
  backgroundMs: number | null;
}

export function lockTimeouts(duration: AutoLockDuration): LockTimeouts {
  const minutes = autoLockMinutes(duration);
  if (minutes === null) return { idleMs: null, backgroundMs: null };
  const idleMs = minutes * 60 * 1000;
  const backgroundMs = idleMs <= BACKGROUND_LOCK_CAP_UP_TO_MS ? Math.min(BACKGROUND_LOCK_MS, idleMs) : idleMs;
  return { idleMs, backgroundMs };
}

export function setupAutoLock(client: WalletClient): () => void {
  let timeouts = lockTimeouts(DEFAULT_AUTO_LOCK_DURATION);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  let lastActivityAt = Date.now();
  let hiddenAt: number | null = null;
  let disposed = false;

  async function lockIfUnlocked() {
    if (await client.isUnlocked()) {
      await client.lock();
    }
  }

  function resetIdleTimer() {
    lastActivityAt = Date.now();
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (timeouts.idleMs === null) return;
    idleTimer = setTimeout(() => {
      void lockIfUnlocked();
    }, timeouts.idleMs);
  }

  function onVisibilityChange() {
    if (document.hidden) {
      hiddenAt = Date.now();
      if (timeouts.backgroundMs !== null) {
        backgroundTimer = setTimeout(() => {
          void lockIfUnlocked();
        }, timeouts.backgroundMs);
      }
      return;
    }
    if (backgroundTimer) {
      clearTimeout(backgroundTimer);
      backgroundTimer = null;
    }
    // Mobile browsers suspend a hidden page's timers, so the time away is read
    // from the clock instead of trusted to the timers above.
    const now = Date.now();
    const awayTooLong = hiddenAt !== null && timeouts.backgroundMs !== null && now - hiddenAt >= timeouts.backgroundMs;
    const idleTooLong = timeouts.idleMs !== null && now - lastActivityAt >= timeouts.idleMs;
    hiddenAt = null;
    if (awayTooLong || idleTooLong) {
      void lockIfUnlocked();
      return;
    }
    resetIdleTimer();
  }

  // A new duration counts as activity: it restarts the idle timer.
  function applyDuration(duration: AutoLockDuration) {
    if (disposed) return;
    timeouts = lockTimeouts(duration);
    resetIdleTimer();
  }

  for (const evt of ACTIVITY_EVENTS) window.addEventListener(evt, resetIdleTimer, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  resetIdleTimer();
  const unsubscribe = client.onEvent((event, data) => {
    if (event === 'autoLockChanged' && isAutoLockDuration(data)) applyDuration(data);
  });
  void client.getAutoLockDuration().then(applyDuration, () => undefined);

  return () => {
    disposed = true;
    unsubscribe();
    if (idleTimer) clearTimeout(idleTimer);
    if (backgroundTimer) clearTimeout(backgroundTimer);
    for (const evt of ACTIVITY_EVENTS) window.removeEventListener(evt, resetIdleTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
