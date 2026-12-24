import {
  IndexedDBWalletRepository,
  IndexedDBContractRepository,
  IndexedDBBatchRegistrationRepository,
  type StorageConfig,
} from '@arkade-os/sdk';
import { IndexedDbAssetSwapRepository, type AssetSwapRepository } from '@arkade-os/swap';

// Suffixed by network and account scope: the SDK keeps one wallet-state
// record per database, which must not be shared across networks or accounts.
export function dbNameFor(prefix: 'wallet' | 'contracts' | 'intents' | 'swaps', network: string, scope: string): string {
  const base = `arkade-${prefix}-${network}`;
  return scope ? `${base}-${scope}` : base;
}

export function createStorageConfig(network: string, scope: string): StorageConfig {
  return {
    walletRepository: new IndexedDBWalletRepository(dbNameFor('wallet', network, scope)),
    contractRepository: new IndexedDBContractRepository(dbNameFor('contracts', network, scope)),
    intentRepository: new IndexedDBBatchRegistrationRepository(dbNameFor('intents', network, scope)),
  };
}

export function createSwapRepository(network: string, scope: string): AssetSwapRepository {
  return new IndexedDbAssetSwapRepository(dbNameFor('swaps', network, scope));
}
