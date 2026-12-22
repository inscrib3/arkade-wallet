import { RestArkProvider, RestExecutorProvider } from '@arkade-os/sdk';
import type { ArkadeInfo, ExecutorInfo } from '@arkade-os/sdk';
import {
  EXECUTOR_DELEGATION_OPTIONS,
  describeNetwork,
  getExecutorUrl,
  type NetworkSettings,
} from './network-settings.js';

// Every remote party the wallet talks to, for Settings > Connection. Strings
// only: ArkadeInfo's bigints can't cross extension messaging.
export interface ConnectionInfo {
  arkServerUrl: string;
  esploraUrl: string;
  // The server's answer when reachable, otherwise the URL-based guess.
  network: string;
  displayName: string;
  arkReachable: boolean;
  serverVersion: string | null;
  signerPubkey: string | null;
  unilateralExitDelay: string | null;
  boardingExitDelay: string | null;
  // null: this network has no executor. A configured but unreachable one is
  // url set + executorReachable false.
  executorUrl: string | null;
  executorReachable: boolean;
  executorVersion: string | null;
  executorPubkey: string | null;
  executorMaxFeeSats: string | null;
}

export function buildConnectionInfo(
  settings: NetworkSettings,
  arkInfo: ArkadeInfo | null,
  executorUrl: string | null,
  executorInfo: ExecutorInfo | null,
): ConnectionInfo {
  const described = describeNetwork(settings);
  return {
    arkServerUrl: settings.arkServerUrl,
    esploraUrl: settings.esploraUrl,
    network: arkInfo?.network ?? described.network,
    displayName: described.displayName,
    arkReachable: arkInfo !== null,
    serverVersion: arkInfo?.version ?? null,
    signerPubkey: arkInfo?.signerPubkey ?? null,
    unilateralExitDelay: arkInfo ? String(arkInfo.unilateralExitDelay) : null,
    boardingExitDelay: arkInfo ? String(arkInfo.boardingExitDelay) : null,
    executorUrl,
    executorReachable: executorInfo !== null,
    executorVersion: executorInfo?.version ?? null,
    executorPubkey: executorInfo?.batchCosignerPubkey ?? null,
    executorMaxFeeSats: executorInfo ? String(EXECUTOR_DELEGATION_OPTIONS.maxFee) : null,
  };
}

// An unreachable server is the answer this screen exists to show, so failures
// and timeouts become null instead of throwing.
async function settleOrNull<T>(work: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function fetchConnectionInfo(
  settings: NetworkSettings,
  timeoutMs = 10_000,
): Promise<ConnectionInfo> {
  const executorUrl = getExecutorUrl(settings.arkServerUrl);
  const [arkInfo, executorInfo] = await Promise.all([
    settleOrNull(() => new RestArkProvider(settings.arkServerUrl).getInfo(), timeoutMs),
    executorUrl
      ? settleOrNull(() => new RestExecutorProvider(executorUrl).getInfo(), timeoutMs)
      : Promise.resolve(null),
  ]);
  return buildConnectionInfo(settings, arkInfo, executorUrl, executorInfo);
}
