import { computed, ref, watch, type Ref } from 'vue';
import type { PaymentTargetResult } from '@inscrib3/core';

export type SendMode = 'ark' | 'onchain' | 'lightning';

// Tracks recipient classification, amount entry, and the onchain "Max" sweep
// flag for SendForm. Offboard fees come out of the VTXO total, so sending the
// raw available balance as an exact amount fails; Max remembers it was max and
// sends "everything after fees" (amount undefined) unless edited or replaced.
export function useSendTarget(
  recipient: Ref<string>,
  availableSats: Ref<number | null>,
  classify: (raw: string) => PaymentTargetResult,
) {
  const mode = ref<SendMode>('ark');
  const address = ref('');
  const lightningInvoice = ref('');
  const amountSats = ref('');
  // True while amountSats came from a BIP21 URI rather than the user.
  const amountFromUri = ref(false);
  const sendingMaxOnchain = ref(false);

  const detection = computed(() => classify(recipient.value));

  const maxAvailableSats = computed<number | null>(() => {
    if (availableSats.value === null) return null;
    if (mode.value === 'ark' || mode.value === 'onchain') return availableSats.value;
    return null;
  });

  watch(recipient, () => {
    const result = detection.value;
    if (!result.ok) return;
    const { rail, target, amountSats: uriAmount } = result.target;

    if (rail === 'ark') mode.value = 'ark';
    else if (rail === 'lightning') mode.value = 'lightning';
    else mode.value = 'onchain';

    if (rail !== 'onchain') sendingMaxOnchain.value = false;

    if (rail === 'lightning') {
      lightningInvoice.value = target;
      address.value = '';
    } else {
      address.value = target;
      lightningInvoice.value = '';
      // Only a URI-filled amount is replaced or cleared, never one the user typed.
      if (uriAmount !== undefined) {
        amountSats.value = String(uriAmount);
        amountFromUri.value = true;
        sendingMaxOnchain.value = false;
      } else if (amountFromUri.value) {
        amountSats.value = '';
        amountFromUri.value = false;
        sendingMaxOnchain.value = false;
      }
    }
  }, { immediate: true });

  function setMax() {
    if (maxAvailableSats.value === null) return;
    amountSats.value = String(maxAvailableSats.value);
    sendingMaxOnchain.value = mode.value === 'onchain';
    amountFromUri.value = false;
  }

  function onAmountEdited() {
    sendingMaxOnchain.value = false;
    // The user has taken the amount over, so a later paste must not clear it.
    amountFromUri.value = false;
  }

  function clearAfterSend() {
    amountSats.value = '';
    sendingMaxOnchain.value = false;
    amountFromUri.value = false;
  }

  return {
    mode,
    address,
    lightningInvoice,
    amountSats,
    amountFromUri,
    sendingMaxOnchain,
    maxAvailableSats,
    setMax,
    onAmountEdited,
    clearAfterSend,
  };
}
