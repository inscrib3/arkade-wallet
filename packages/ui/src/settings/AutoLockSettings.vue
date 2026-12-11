<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { AUTO_LOCK_DURATIONS, type AutoLockDuration } from '@inscrib3/core';
import { useWalletClient } from '../wallet-client-key.js';

const client = useWalletClient();

const LABELS: Record<AutoLockDuration, string> = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '30m': '30 minutes',
  '1h': '1 hour',
  '6h': '6 hours',
  '24h': '24 hours',
  forever: 'Until browser closes',
};

const selected = ref<AutoLockDuration | null>(null);
const saving = ref(false);
const saved = ref(false);
const error = ref('');

onMounted(async () => {
  try {
    selected.value = await client.getAutoLockDuration();
  } catch (e: unknown) {
    error.value = String(e);
  }
});

async function save(duration: AutoLockDuration) {
  saving.value = true;
  saved.value = false;
  error.value = '';
  try {
    await client.setAutoLockDuration(duration);
    saved.value = true;
  } catch (e: unknown) {
    error.value = String(e);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="settings-view auto-lock-settings">
    <p class="hint">Lock the wallet after this long without activity. You then need your password again.</p>
    <label>
      Keep unlocked for
      <select
        v-model="selected"
        :disabled="selected === null || saving"
        data-testid="auto-lock-duration"
        @change="selected && save(selected)"
      >
        <option v-for="duration in AUTO_LOCK_DURATIONS" :key="duration" :value="duration">
          {{ LABELS[duration] }}
        </option>
      </select>
    </label>
    <p v-if="selected === 'forever'" class="hint warning">
      Anyone with access to this device can spend your funds until the browser closes. Reloading the extension or tab also locks it.
    </p>
    <p v-else-if="selected === '6h' || selected === '24h'" class="hint">
      In the web app this also applies while the tab is in the background.
    </p>
    <p v-if="saved" class="hint">Saved.</p>
    <p v-if="error" class="hint warning">{{ error }}</p>
  </div>
</template>

<style scoped>
.auto-lock-settings { display: flex; flex-direction: column; gap: 14px; }
select {
  appearance: auto;
  background: var(--color-surface-alt);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text);
  font: inherit;
  padding: 10px 12px;
  width: 100%;
}
select:focus { border-color: var(--color-accent); outline: none; }
</style>
