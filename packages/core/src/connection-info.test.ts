import { describe, expect, test } from 'bun:test';
import type { ArkadeInfo, ExecutorInfo } from '@arkade-os/sdk';
import { buildConnectionInfo } from './connection-info.js';
import { NETWORK_PRESETS } from './network-settings.js';

const mainnet = NETWORK_PRESETS.find((p) => p.network === 'bitcoin')!;
const settings = { arkServerUrl: mainnet.arkServerUrl, esploraUrl: mainnet.esploraUrl };

// Only the fields buildConnectionInfo reads - the real ArkadeInfo carries a few
// dozen more that this shaping logic never touches.
const arkInfo = {
  network: 'bitcoin',
  version: 'v0.9.16-rc.12',
  signerPubkey: '038202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
  unilateralExitDelay: 605184n,
  boardingExitDelay: 7776256n,
} as unknown as ArkadeInfo;

const executorInfo: ExecutorInfo = {
  version: 'v0.0.9',
  network: 'bitcoin',
  batchCosignerPubkey: '020d3db2200cf50254c66424b4ef06f5b62f5606ba45636c54a372bacad4f0a515',
  operatorPubkey: '038202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
};

describe('buildConnectionInfo', () => {
  test('reports the server’s own network and details when it answers', () => {
    const info = buildConnectionInfo(settings, arkInfo, null, null);
    expect(info.arkReachable).toBe(true);
    expect(info.network).toBe('bitcoin');
    expect(info.serverVersion).toBe('v0.9.16-rc.12');
    expect(info.signerPubkey).toBe(arkInfo.signerPubkey);
    // bigints stringified - they have to survive postMessage.
    expect(info.unilateralExitDelay).toBe('605184');
    expect(info.boardingExitDelay).toBe('7776256');
  });

  test('falls back to the URL-based guess when the server is unreachable', () => {
    const info = buildConnectionInfo(settings, null, null, null);
    expect(info.arkReachable).toBe(false);
    expect(info.network).toBe('bitcoin');
    expect(info.serverVersion).toBeNull();
    expect(info.signerPubkey).toBeNull();
    expect(info.unilateralExitDelay).toBeNull();
  });

  test('a custom server with no executor reports no executor service', () => {
    const custom = { arkServerUrl: 'https://my-own.example', esploraUrl: 'https://my-own.example/api' };
    const info = buildConnectionInfo(custom, null, null, null);
    expect(info.executorUrl).toBeNull();
    expect(info.executorReachable).toBe(false);
    expect(info.network).toBe('custom');
  });

  test('a reachable executor reports its version, cosigner key and max fee', () => {
    const info = buildConnectionInfo(settings, arkInfo, 'https://executor.arkade.sh', executorInfo);
    expect(info.executorUrl).toBe('https://executor.arkade.sh');
    expect(info.executorReachable).toBe(true);
    expect(info.executorVersion).toBe('v0.0.9');
    expect(info.executorPubkey).toBe(executorInfo.batchCosignerPubkey);
    expect(info.executorMaxFeeSats).toBe('1000');
  });

  // The distinction that matters for the UI: "this network has no executor"
  // must not look the same as "the executor is down", because the second one
  // means VTXOs silently stop being renewed while the wallet is closed.
  test('a configured but unreachable executor keeps its URL and reports it down', () => {
    const info = buildConnectionInfo(settings, arkInfo, 'https://executor.arkade.sh', null);
    expect(info.executorUrl).toBe('https://executor.arkade.sh');
    expect(info.executorReachable).toBe(false);
    expect(info.executorVersion).toBeNull();
    expect(info.executorPubkey).toBeNull();
  });
});
