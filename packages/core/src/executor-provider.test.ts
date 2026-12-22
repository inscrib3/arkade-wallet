import { describe, expect, test } from 'bun:test';
import type { ExecutorDelegation, ExecutorInfo, ExecutorProvider } from '@arkade-os/sdk';
import { readCachedExecutorInfo, withExecutorInfoCache } from './executor-provider.js';
import { inMemoryStore } from './test-helpers.js';

const URL_A = 'https://executor.arkade.sh';
const URL_B = 'https://executor.mutinynet.arkade.sh';

function info(batchCosignerPubkey: string): ExecutorInfo {
  return {
    version: 'v0.0.9',
    network: 'bitcoin',
    batchCosignerPubkey,
    operatorPubkey: '038202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
  };
}

function stub(initial: ExecutorInfo, opts: { fail?: boolean } = {}) {
  const calls = { getInfo: 0, registerDelegation: 0, listTemplates: 0, getDelegation: 0 };
  const state = { current: initial, fail: opts.fail ?? false };
  const provider: ExecutorProvider = {
    async getInfo() {
      calls.getInfo++;
      if (state.fail) throw new Error('ECONNREFUSED');
      return state.current;
    },
    async listTemplates() {
      calls.listTemplates++;
      return [];
    },
    async registerDelegation(templateId, variables) {
      calls.registerDelegation++;
      return { id: 1, inputs: [], status: 'active', templateId, variables } satisfies ExecutorDelegation;
    },
    async getDelegation() {
      calls.getDelegation++;
      return { delegation: { id: 1, inputs: [], status: 'active', templateId: 't', variables: {} }, coins: [] };
    },
  };
  return { provider, calls, state };
}

describe('withExecutorInfoCache', () => {
  test('returns live info and remembers it', async () => {
    const store = inMemoryStore();
    const { provider } = stub(info('aa'));
    const cached = withExecutorInfoCache(provider, URL_A, store);

    expect((await cached.getInfo()).batchCosignerPubkey).toBe('aa');
    expect((await readCachedExecutorInfo(URL_A, store))?.batchCosignerPubkey).toBe('aa');

    const down = withExecutorInfoCache(stub(info('aa'), { fail: true }).provider, URL_A, store);
    expect((await down.getInfo()).batchCosignerPubkey).toBe('aa');
  });

  test('falls back to the cached keys when the service is unreachable', async () => {
    const store = inMemoryStore();
    const s = stub(info('bb'));
    const cached = withExecutorInfoCache(s.provider, URL_A, store);
    await cached.getInfo();

    s.state.fail = true;
    expect((await cached.getInfo()).batchCosignerPubkey).toBe('bb');
  });

  test('rethrows when the service is down and nothing is cached', async () => {
    const cached = withExecutorInfoCache(stub(info('cc'), { fail: true }).provider, URL_A, inMemoryStore());
    await expect(cached.getInfo()).rejects.toThrow('ECONNREFUSED');
  });

  test('ignores a cache entry written for a different URL', async () => {
    const store = inMemoryStore();
    await withExecutorInfoCache(stub(info('dd')).provider, URL_A, store).getInfo();

    expect(await readCachedExecutorInfo(URL_B, store)).toBeNull();
    const other = withExecutorInfoCache(stub(info('dd'), { fail: true }).provider, URL_B, store);
    await expect(other.getInfo()).rejects.toThrow('ECONNREFUSED');
  });

  test('a live answer overwrites stale cached keys', async () => {
    const store = inMemoryStore();
    const s = stub(info('old'));
    const cached = withExecutorInfoCache(s.provider, URL_A, store);
    await cached.getInfo();

    s.state.current = info('rotated');
    expect((await cached.getInfo()).batchCosignerPubkey).toBe('rotated');

    s.state.fail = true;
    expect((await cached.getInfo()).batchCosignerPubkey).toBe('rotated');
  });

  test('returns the live answer even when caching it fails', async () => {
    const store = inMemoryStore();
    store.set = async () => {
      throw new Error('QUOTA_BYTES quota exceeded');
    };
    const cached = withExecutorInfoCache(stub(info('ff')).provider, URL_A, store);
    expect((await cached.getInfo()).batchCosignerPubkey).toBe('ff');
  });

  test('rethrows the service error when reading the cache also fails', async () => {
    const store = inMemoryStore();
    store.get = async () => {
      throw new Error('storage unavailable');
    };
    const cached = withExecutorInfoCache(stub(info('gg'), { fail: true }).provider, URL_A, store);
    await expect(cached.getInfo()).rejects.toThrow('ECONNREFUSED');
  });

  test('registerDelegation, listTemplates and getDelegation pass straight through without caching', async () => {
    const s = stub(info('ee'));
    const cached = withExecutorInfoCache(s.provider, URL_A, inMemoryStore());
    await cached.registerDelegation('tpl', {});
    await cached.registerDelegation('tpl', {});
    await cached.listTemplates();
    await cached.getDelegation('ark1qtest');
    expect(s.calls.registerDelegation).toBe(2);
    expect(s.calls.listTemplates).toBe(1);
    expect(s.calls.getDelegation).toBe(1);
  });
});
