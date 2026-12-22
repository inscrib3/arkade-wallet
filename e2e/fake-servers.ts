import type { Page } from '@playwright/test';
import { ExecutorContractHandler, getNetwork } from '@arkade-os/sdk';
import { hex } from '@scure/base';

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

// Captured from https://executor.arkade.sh/v1/info.
const EXECUTOR_INFO = {
  version: 'v0.0.9',
  network: 'bitcoin',
  batchCosignerPubkey: '020d3db2200cf50254c66424b4ef06f5b62f5606ba45636c54a372bacad4f0a515',
  operatorPubkey: '038202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
  sealingPubkey: '03286cd6cbdc3498be0934d6b19ae82f70d0b9bb145b2e89c179dfc788e1217308',
};

// Decodes a positive Bitcoin ScriptNum hex string as sent in Executor delegation variables.
function decodeScriptNum(encodedHex: string): number {
  const bytes = hex.decode(encodedHex);
  if (bytes.length === 0) return 0;
  let result = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = i === bytes.length - 1 ? bytes[i] & 0x7f : bytes[i];
    result += byte * 2 ** (8 * i);
  }
  return bytes[bytes.length - 1] & 0x80 ? -result : result;
}

function buildFakeDelegation(
  id: number,
  body: { templateId: string; variables: Record<string, string>; expiresAt?: number },
) {
  const { templateId, variables, expiresAt } = body;
  const isBoarding = variables.boarding_exit_delay !== undefined;
  const template = isBoarding ? ('boarding' as const) : ('renewal' as const);
  const serialized = ExecutorContractHandler.serializeParams({
    template,
    owner: hex.decode(variables.owner),
    exitDelay: decodeScriptNum(variables.exit_delay),
    renewalWindow: decodeScriptNum(variables.renewal_window),
    maxFee: decodeScriptNum(variables.max_fee),
    ...(isBoarding ? { boardingExitDelay: decodeScriptNum(variables.boarding_exit_delay) } : {}),
    batchCosignerPubKey: hex.decode(EXECUTOR_INFO.batchCosignerPubkey),
    operatorPubKey: hex.decode(EXECUTOR_INFO.operatorPubkey),
  });
  const watchScript = ExecutorContractHandler.createScript(serialized);
  const bitcoin = getNetwork('bitcoin');
  const operatorXOnly = hex.decode(EXECUTOR_INFO.operatorPubkey).subarray(1);
  const address = isBoarding
    ? watchScript.onchainAddress(bitcoin)
    : watchScript.address(bitcoin.hrp, operatorXOnly).encode();

  return {
    id,
    status: 'active' as const,
    templateId,
    variables,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    inputs: [
      {
        name: isBoarding ? 'deposit' : 'funds',
        onchain: isBoarding,
        script: hex.encode(watchScript.pkScript),
        address,
      },
    ],
  };
}

const isExternal = (url: URL): boolean => url.hostname !== 'localhost';

// Answers for a wallet with no onchain history, so a test never waits on a live
// server. Routes added after this call take priority. Returns the external
// requests nothing answered; they are blocked.
export async function serveFakeServers(page: Page): Promise<string[]> {
  const unansweredRequests: string[] = [];
  const nowS = Math.floor(Date.now() / 1000);
  let nextDelegationId = 1;
  const delegationsByAddress = new Map<string, ReturnType<typeof buildFakeDelegation>>();

  await page.route(isExternal, async (route) => {
    unansweredRequests.push(`${route.request().method()} ${route.request().url()}`);
    await route.abort();
  });
  await page.route('**/v1/info', (route) => route.fulfill({ json: ARK_SERVER_INFO }));
  // Registered after **/v1/info so Playwright's LIFO matching gives the executor host its own /v1/info.
  await page.route('https://executor.arkade.sh/v1/info', (route) => route.fulfill({ json: EXECUTOR_INFO }));
  await page.route('https://executor.arkade.sh/v1/delegation**', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        templateId: string;
        variables: Record<string, string>;
        expiresAt?: number;
      };
      const delegation = buildFakeDelegation(nextDelegationId++, body);
      delegationsByAddress.set(delegation.inputs[0].address, delegation);
      return route.fulfill({ json: { delegation } });
    }
    const address = new URL(route.request().url()).searchParams.get('address') ?? '';
    const delegation = delegationsByAddress.get(address);
    if (!delegation) return route.fulfill({ status: 404, json: { message: 'delegation not found' } });
    return route.fulfill({ json: { delegation, coins: [] } });
  });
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
