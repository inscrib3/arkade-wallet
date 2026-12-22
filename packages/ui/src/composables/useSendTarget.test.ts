import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import type { PaymentTargetResult } from '@inscrib3/core';
import { useSendTarget } from './useSendTarget.js';

const ARK = 'ark1qexample';
const BTC = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const BTC_LEGACY = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
const INVOICE = 'lnbc2500u1example';

// Matches classifyPaymentTarget's return shape for the target types under test.
function classify(raw: string): PaymentTargetResult {
  if (raw === ARK) return { ok: true, target: { rail: 'ark', target: ARK } };
  if (raw === BTC) return { ok: true, target: { rail: 'onchain', target: BTC } };
  if (raw === BTC_LEGACY) return { ok: true, target: { rail: 'onchain', target: BTC_LEGACY } };
  if (raw === INVOICE) return { ok: true, target: { rail: 'lightning', target: INVOICE } };
  if (raw === `bitcoin:${BTC}?amount=0.0001`) {
    return { ok: true, target: { rail: 'onchain', target: BTC, amountSats: 10_000 } };
  }
  return { ok: false, reason: 'Unrecognised' };
}

let scope: EffectScope;

beforeEach(() => {
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

function setup(initialRecipient: string, availableSats = 100_000) {
  const recipient = ref(initialRecipient);
  const available = ref<number | null>(availableSats);
  const state = scope.run(() => useSendTarget(recipient, available, classify))!;
  const setRecipient = async (next: string) => {
    recipient.value = next;
    await nextTick();
  };
  return { ...state, recipient, available, setRecipient };
}

describe('useSendTarget', () => {
  test('clears sendingMaxOnchain when a BIP21 URI replaces the amount', async () => {
    const s = setup(BTC, 100_000);
    s.setMax();
    expect(s.amountSats.value).toBe('100000');
    expect(s.sendingMaxOnchain.value).toBe(true);

    await s.setRecipient(`bitcoin:${BTC}?amount=0.0001`);
    expect(s.mode.value).toBe('onchain');
    expect(s.amountSats.value).toBe('10000');
    expect(s.sendingMaxOnchain.value).toBe(false);
  });

  test('clears sendingMaxOnchain when switching from onchain to Ark', async () => {
    const s = setup(BTC, 100_000);
    s.setMax();
    expect(s.sendingMaxOnchain.value).toBe(true);

    await s.setRecipient(ARK);
    expect(s.mode.value).toBe('ark');
    expect(s.sendingMaxOnchain.value).toBe(false);
  });

  test('clears sendingMaxOnchain when switching from onchain to Lightning', async () => {
    const s = setup(BTC, 100_000);
    s.setMax();
    expect(s.sendingMaxOnchain.value).toBe(true);

    await s.setRecipient(INVOICE);
    expect(s.mode.value).toBe('lightning');
    expect(s.sendingMaxOnchain.value).toBe(false);
  });

  test('keeps a Max amount when replacing a BIP21 URI with a bare onchain address', async () => {
    const s = setup(`bitcoin:${BTC}?amount=0.0001`, 100_000);
    expect(s.amountSats.value).toBe('10000');

    s.setMax();
    expect(s.amountSats.value).toBe('100000');
    expect(s.sendingMaxOnchain.value).toBe(true);

    await s.setRecipient(BTC_LEGACY);
    expect(s.mode.value).toBe('onchain');
    expect(s.amountSats.value).toBe('100000');
    expect(s.sendingMaxOnchain.value).toBe(true);
  });

  test('keeps sendingMaxOnchain false when editing the amount after Max', () => {
    const s = setup(BTC, 100_000);
    s.setMax();
    s.amountSats.value = '5000';
    s.onAmountEdited();
    expect(s.sendingMaxOnchain.value).toBe(false);
  });
});
