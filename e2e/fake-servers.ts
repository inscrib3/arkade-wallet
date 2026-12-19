import type { Page } from '@playwright/test';

// Captured from https://arkade.computer/v1/info, without the deprecated signers.
const ARK_SERVER_INFO = {
  version: 'v0.9.29',
  signerPubkey: '038202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
  forfeitPubkey: '03b43a8363118c084a04d4f6a50ebfa58e81957f8cceceb2aee0ab64c9fd2d9977',
  forfeitAddress: 'bc1qzzdzp5c443vsetzatf2ra6hku322y7e5aq50rs',
  checkpointTapscript: '039e0440b27520b43a8363118c084a04d4f6a50ebfa58e81957f8cceceb2aee0ab64c9fd2d9977ac',
  network: 'bitcoin',
  sessionDuration: '60',
  unilateralExitDelay: '605184',
  boardingExitDelay: '7776256',
  utxoMinAmount: '330',
  utxoMaxAmount: '50000000',
  vtxoMinAmount: '330',
  vtxoMaxAmount: '50000000',
  dust: '330',
  fees: { intentFee: { offchainInput: '', offchainOutput: '', onchainInput: '', onchainOutput: '200.0' }, txFeeRate: '0' },
  scheduledSession: null,
  deprecatedSigners: [],
  serviceStatus: {},
  digest: '245807dcd5bb6a2fa39bef15f69de30fbc07bd95a2fab8318921b91f9ca1508b',
  maxTxWeight: '40000',
  maxOpReturnOutputs: '2',
};

// Captured from https://delegate.arkade.money/v1/delegator/info.
const DELEGATE_ADDRESS =
  'ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjameey7utqna2a6tc5pp998fa8ah36x7y55r7x7r8gvrzeh6swjl2lpft4vdjy';
const DELEGATOR_INFO = {
  pubkey: '026d7d45360014bce9a8ad30a10c28dd1571a22a2e90c9682268404d37b5b114a6',
  fee: '0',
  delegatorAddress: DELEGATE_ADDRESS,
  delegateAddress: DELEGATE_ADDRESS,
};

const isExternal = (url: URL): boolean => url.hostname !== 'localhost';

// Answers for a wallet with no onchain history, so a test never waits on a live
// server. Routes added after this call take priority. Returns the external
// requests nothing answered; they are blocked.
export async function serveFakeServers(page: Page): Promise<string[]> {
  const unansweredRequests: string[] = [];
  const nowS = Math.floor(Date.now() / 1000);

  await page.route(isExternal, async (route) => {
    unansweredRequests.push(`${route.request().method()} ${route.request().url()}`);
    await route.abort();
  });
  await page.route('**/v1/info', (route) => route.fulfill({ json: ARK_SERVER_INFO }));
  await page.route('**/v1/delegator/info', (route) => route.fulfill({ json: DELEGATOR_INFO }));
  await page.route('**/v1/indexer/vtxos?**', (route) =>
    route.fulfill({ json: { vtxos: [], page: { current: 0, next: 0, total: 0 } } }),
  );
  await page.route('**/v1/indexer/script/subscribe', (route) => route.fulfill({ json: { subscriptionId: 'e2e' } }));
  // Event streams stay open and silent, like the real ones when nothing happens.
  await page.route('**/v1/indexer/script/subscription/**', () => undefined);
  await page.route('**/api/address/*/{utxo,txs}', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/blocks', (route) =>
    route.fulfill({ json: [{ id: '0'.repeat(64), height: 980_000, mediantime: nowS - 3_600 }] }),
  );
  await page.route('**/api/v1/prices', (route) => route.fulfill({ json: { time: nowS, USD: 50_000, EUR: 45_000 } }));
  await page.routeWebSocket(isExternal, () => undefined);

  return unansweredRequests;
}
