import { WalletManager } from '@inscrib3/core';
import { BackgroundRouter } from '../src/lib/messaging/background-router.js';
import { createExtensionKeyValueStore } from '../src/lib/wallet/extension-kv-store.js';
import { rememberDownloadedUpdates } from '../src/lib/wallet/version-check.js';

// Not `type: 'module'`: WXT then shares chunks with the pages and leaves lazy
// import() calls, which Chrome refuses in a service worker. A classic background
// is built as one file with those imports inlined.
export default defineBackground({
  main() {
    const store = createExtensionKeyValueStore();
    const manager = new WalletManager(store);
    const router = new BackgroundRouter(manager, store);
    router.init();
    rememberDownloadedUpdates(store);
  },
});
