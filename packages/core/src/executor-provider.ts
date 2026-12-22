import { RestExecutorProvider } from '@arkade-os/sdk';
import type { ExecutorInfo, ExecutorProvider } from '@arkade-os/sdk';
import type { KeyValueStore } from './key-value-store.js';

const EXECUTOR_INFO_STORAGE_KEY = 'arkade:executor:info';

interface CachedExecutorInfo {
  url: string;
  info: ExecutorInfo;
}

// Caches the executor's public keys so an executor outage after a local cache
// reset still lets the wallet watch its delegated renewal and boarding scripts
// for incoming/existing funds. Live data always wins.
export function createCachingExecutorProvider(
  url: string,
  store: KeyValueStore,
): ExecutorProvider {
  return withExecutorInfoCache(new RestExecutorProvider(url), url, store);
}

export async function readCachedExecutorInfo(
  url: string,
  store: KeyValueStore,
): Promise<ExecutorInfo | null> {
  const cached = await store.get<CachedExecutorInfo>(EXECUTOR_INFO_STORAGE_KEY).catch(() => undefined);
  return cached && cached.url === url ? cached.info : null;
}

export function withExecutorInfoCache(
  live: ExecutorProvider,
  url: string,
  store: KeyValueStore,
): ExecutorProvider {
  return {
    async getInfo(): Promise<ExecutorInfo> {
      let info: ExecutorInfo;
      try {
        info = await live.getInfo();
      } catch (e) {
        // Best-effort, like the write below: a broken cache read must not
        // mask why the service itself failed.
        const cached = await readCachedExecutorInfo(url, store);
        // Keyed by URL so a different executor's keys are never used.
        if (!cached) throw e;
        return cached;
      }
      // Remembering the answer is best-effort: a storage failure (quota, a
      // browser.storage error) must not throw away a live answer.
      await store
        .set(EXECUTOR_INFO_STORAGE_KEY, { url, info } satisfies CachedExecutorInfo)
        .catch(() => undefined);
      return info;
    },
    listTemplates: () => live.listTemplates(),
    registerDelegation: (templateId, variables, options) => live.registerDelegation(templateId, variables, options),
    getDelegation: (address, options) => live.getDelegation(address, options),
    ...(live.registerArtifact ? { registerArtifact: (doc, opts) => live.registerArtifact!(doc, opts) } : {}),
    ...(live.getArtifact ? { getArtifact: (id, opts) => live.getArtifact!(id, opts) } : {}),
    ...(live.registerTemplate ? { registerTemplate: (doc, opts) => live.registerTemplate!(doc, opts) } : {}),
    ...(live.getTemplate ? { getTemplate: (id, opts) => live.getTemplate!(id, opts) } : {}),
  };
}
