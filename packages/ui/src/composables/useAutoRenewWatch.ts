import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';

const GRACE_MS = 5 * 60_000;
const RECHECK_MS = 20_000;

// The SDK renews expiring and swept coins by itself (it checks every minute and
// joins the next batch), so the user is only asked to act if renewal is still
// needed after a few minutes, meaning the automatic one is stuck.
//
// The SDK leaves a coin out of the list while it tries to renew it, and puts it
// back if that fails. So a coin that disappears only counts as renewed once it
// has stayed away for the whole grace period; until then the rechecks go on and
// the time already waited is kept.
export function useAutoRenewWatch(
  needsRenewal: Ref<boolean>,
  recheck: () => Promise<void>,
  recheckMs = RECHECK_MS,
) {
  const neededSince = ref<number | null>(null);
  const nowMs = ref(Date.now());
  let goneSince: number | null = null;
  let recheckHandle: ReturnType<typeof setInterval> | null = null;

  const autoRenewStuck = computed(
    () => needsRenewal.value && neededSince.value !== null && nowMs.value - neededSince.value >= GRACE_MS,
  );

  function stop() {
    if (recheckHandle) clearInterval(recheckHandle);
    recheckHandle = null;
    neededSince.value = null;
    goneSince = null;
  }

  function checkAgain() {
    nowMs.value = Date.now();
    if (goneSince !== null && nowMs.value - goneSince >= GRACE_MS) stop();
    else void recheck();
  }

  watch(needsRenewal, (needed) => {
    nowMs.value = Date.now();
    if (!needed) {
      goneSince = nowMs.value;
      return;
    }
    goneSince = null;
    neededSince.value ??= nowMs.value;
    recheckHandle ??= setInterval(checkAgain, recheckMs);
  }, { immediate: true });

  onScopeDispose(stop);

  return { autoRenewStuck };
}
