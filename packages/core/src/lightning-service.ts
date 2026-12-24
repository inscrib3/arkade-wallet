import { hex } from '@scure/base';
import { contractSigner, VHTLC, type IWallet, type RestArkProvider, type RestIndexerProvider } from '@arkade-os/sdk';
import {
  RfqSwapManager,
  arkadeRefunder,
  preimageForSwapRecord,
  pushClaim,
  readLockupFate,
  rfqClaimSecretOf,
  type LightningReceiveSwap,
  type LockupVtxo,
  type RfqSwap,
} from '@arkade-os/swap/protocol';
import { btcOn, createSwapClient, type AssetSwapRepository, type Outcome, type Quote, type Swap, type SwapClient } from '@arkade-os/swap';
import { Client as SatoraClient, type SwapActions } from '@satora/swap';
import type { KeyValueStore } from './key-value-store.js';
import { decodeInvoice } from './bolt11.js';
import { PasswordCipher } from './session.js';
import { KeyValueRfqSwapStore } from './rfq-swap-store.js';
import { SatoraSignerStorage } from './satora-signer-storage.js';
import { KeyValueSatoraSwapStorage } from './satora-swap-storage.js';
import type { NetworkInfo } from './network-settings.js';
import { assertValidAmount, assertValidAddress } from './validation.js';
import { verifySatoraSendQuote, assertLightningFee } from './satora-verify.js';
import { createSwapRepository } from './storage.js';
import { ARK_LABS_SOLVER_CARD } from './ark-labs-solver-card.js';

// Txids that came from a Lightning swap: a completed swap settles as an
// ordinary Ark tx, so history needs this set to label it 'lightning'.
function txidsStorageKey(network: string, scope: string): string {
  const base = `arkade:lightning:txids:${network}`;
  return scope ? `${base}:${scope}` : base;
}

// Lightning is mainnet-only in this wallet (see init).
const ARKADE_BTC = btcOn('arkade', 'bitcoin');

// Outcomes of the swap client's swaps; anything else is still in progress.
const SWAP_FAILED_OUTCOMES = new Set<Outcome>(['failed', 'refunded', 'lapsed', 'cancelled', 'needs_recovery']);
const SEND_SETTLE_TIMEOUT_MS = 5 * 60_000;

type ArkProvider = Pick<RestArkProvider, 'getInfo' | 'submitTx' | 'finalizeTx'>;
type IndexerProvider = Pick<RestIndexerProvider, 'getVtxos' | 'getVirtualTxs'>;

// Terminal Satora statuses; anything else is still in progress.
const SATORA_SETTLED_STATUSES = new Set(['clientredeemed', 'serverredeemed']);
const SATORA_FAILED_STATUSES = new Set([
  'clientrefunded',
  'expired',
  'clientinvalidfunded',
  'clientfundedtoolate',
  'serverwontfund',
  'clientfundedserverrefunded',
  'clientrefundedserverfunded',
  'clientrefundedserverrefunded',
  'clientredeemedandclientrefunded',
]);

// After funding, a payment that didn't settle must never read as paid.
function lightningPaymentFailed(status: string): Error {
  return new Error(`LIGHTNING_PAYMENT_FAILED: the invoice was not paid (swap ${status}). The funds go back to your wallet through the swap's refund.`);
}

function lightningPaymentPending(status: string): Error {
  return new Error(`LIGHTNING_PAYMENT_PENDING: not settled after 5 minutes (swap ${status}). It may still go through - check Activity before paying this invoice again.`);
}

type SwapProvider = 'satora' | 'arkade';

// How long a prepared payment may wait for the user's confirmation.
const QUOTE_TTL_MS = 2 * 60_000;

export interface LightningPaymentQuote {
  quoteId: string;
  invoiceAmountSats: number;
  feeSats: number;
  totalSats: number;
}

interface ArkadeSendRequest {
  quote: Quote;
  fundAmount: number;
  paymentHash: string;
  // The lockup the funding pays, where the solver's claim later reveals the preimage.
  lockupPkScript: Uint8Array | null;
}
type PreparedPayment =
  | { provider: 'arkade'; quoteId: string; amount: number; request: ArkadeSendRequest }
  | { provider: 'satora'; quoteId: string; amount: number; response: { id: string; arkade_vhtlc_address: string } };

// arkade_claim_txid only exists on the Arkade members of Satora's swap union.
function satoraClaimTxid(swap: object): string | undefined {
  const claimTxid = (swap as { arkade_claim_txid?: string | null }).arkade_claim_txid;
  return claimTxid ?? undefined;
}

// Two Lightning<->Ark swap providers: Arkade RFQ first, Satora as fallback.
// Fallback only happens before any funds move - once a provider is funded,
// the swap is committed to it. Both persist in-flight swaps so claims and
// refunds resume after a restart.
//
// Arkade RFQ swaps go through the swap client. Swaps made by the wallet's
// earlier swap code lock funds in a VHTLC, which the next swap release can no
// longer settle, so the legacy manager stays only to finish those: it never
// starts a new swap.
export class LightningService {
  private wallet: IWallet | null = null;
  private arkProvider: ArkProvider | null = null;
  private indexerProvider: IndexerProvider | null = null;
  private swapStore: KeyValueRfqSwapStore | null = null;
  private legacyManager: RfqSwapManager | null = null;
  private swapClient: SwapClient | null = null;
  private swapRepository: AssetSwapRepository | null = null;
  private stopSwapUpdates: (() => void) | null = null;
  private satora: SatoraClient | null = null;
  private network: string | null = null;
  private scope: string | null = null;

  // Latest swap state from each Arkade backend, for getInvoiceStatus().
  private readonly latestSwapById = new Map<string, Swap>();
  private readonly latestByRfqId = new Map<string, RfqSwap>();
  // Which provider owns a swap id, so status polls are routed explicitly.
  private readonly providerById = new Map<string, SwapProvider>();
  private readonly preparedPayments = new Map<string, PreparedPayment & { preparedAt: number }>();

  constructor(private readonly store: KeyValueStore) {}

  async init(
    wallet: IWallet,
    networkInfo: NetworkInfo,
    arkProvider: ArkProvider,
    indexerProvider: IndexerProvider,
    password: string,
    scope: string,
    isMainnet: boolean,
  ): Promise<void> {
    this.network = networkInfo.network;
    this.scope = scope;
    this.wallet = wallet;
    this.arkProvider = arkProvider;
    this.indexerProvider = indexerProvider;
    // Both providers are mainnet-only (Satora's API, the RFQ solver), so on
    // any other network Lightning reports itself unavailable instead of
    // failing mid-request.
    if (!isMainnet) return;
    await Promise.all([
      this.initSwapClient(wallet),
      this.initLegacyArkadeRfq(wallet, arkProvider, indexerProvider),
      this.initSatora(networkInfo, password),
    ]);
  }

  private async initSwapClient(wallet: IWallet): Promise<void> {
    try {
      const repository = createSwapRepository(this.network as string, this.scope ?? '');
      const client = createSwapClient({
        wallet,
        repository,
        discovery: { localCards: [ARK_LABS_SOLVER_CARD] },
        corridors: { lightning: { decode: decodeInvoice } },
      });
      this.stopSwapUpdates = client.onUpdate(({ swap }) => this.latestSwapById.set(swap.id, swap));
      // Reads stored swaps and resumes any still in flight.
      await client.ready;
      this.swapRepository = repository;
      this.swapClient = client;
    } catch (error) {
      console.warn('[lightning] Arkade swap client failed to start', error);
      this.swapClient = null;
    }
  }

  private async initLegacyArkadeRfq(wallet: IWallet, arkProvider: ArkProvider, indexerProvider: IndexerProvider): Promise<void> {
    try {
      const swapStore = new KeyValueRfqSwapStore(this.store, this.network as string, this.scope ?? '');
      const contracts = await wallet.getContractManager();
      const manager = new RfqSwapManager(
        { indexer: indexerProvider, contracts, repository: swapStore },
        {
          events: {
            onSwapUpdate: (swap) => this.latestByRfqId.set(swap.rfqId, swap),
            onSwapCompleted: (swap) => this.latestByRfqId.set(swap.rfqId, swap),
            onSwapFailed: (swap) => this.latestByRfqId.set(swap.rfqId, swap),
          },
        },
      );
      manager.setCallbacks({
        claimLockup: (swap, vtxos, options) => this.claimLockup(swap, vtxos, options),
        refundArkade: arkadeRefunder({ operator: arkProvider, contracts, wallet, repository: swapStore }),
      });
      // Resumes swaps left in flight by a previous session.
      await manager.restoreFromRepository();
      await manager.start();
      this.swapStore = swapStore;
      this.legacyManager = manager;
    } catch {
      this.swapStore = null;
      this.legacyManager = null;
    }
  }

  private async initSatora(networkInfo: NetworkInfo, password: string): Promise<void> {
    try {
      const cipher = new PasswordCipher(password);
      const signerStorage = new SatoraSignerStorage(this.store, cipher, this.scope ?? '');
      const swapStorage = new KeyValueSatoraSwapStorage(this.store, this.network as string, cipher, this.scope ?? '');
      const client = await SatoraClient.builder()
        // Without these the SDK defaults to mainnet URLs whatever network is active.
        .withArkadeServerUrl(networkInfo.arkServerUrl)
        .withEsploraUrl(networkInfo.esploraUrl)
        .withSignerStorage(signerStorage)
        .withSwapStorage(swapStorage)
        .withAutoClaim({ onActionRequired: (swapId, actions) => this.handleSatoraActionRequired(swapId, actions) })
        .build();
      await client.startTracking();
      this.satora = client;
    } catch {
      this.satora = null;
    }
  }

  async dispose(): Promise<void> {
    this.network = null;
    this.scope = null;
    // Swap ids must not stay queryable after switching accounts.
    this.latestByRfqId.clear();
    this.latestSwapById.clear();
    this.providerById.clear();
    this.preparedPayments.clear();
    const manager = this.legacyManager;
    const client = this.swapClient;
    const satora = this.satora;
    this.stopSwapUpdates?.();
    this.stopSwapUpdates = null;
    this.legacyManager = null;
    this.swapClient = null;
    this.swapRepository = null;
    this.satora = null;
    this.swapStore = null;
    this.wallet = null;
    this.arkProvider = null;
    this.indexerProvider = null;
    await Promise.all([
      manager ? withLockTimeout(manager.stop()) : undefined,
      client ? withLockTimeout(client[Symbol.asyncDispose]()) : undefined,
      satora
        ? Promise.resolve()
            .then(() => satora.stopTracking())
            .catch(() => undefined)
        : undefined,
    ]);
  }

  // The legacy manager only finishes old swaps, so it doesn't make Lightning available.
  isAvailable(): boolean {
    return this.swapClient !== null || this.satora !== null;
  }

  async createInvoice(amountSats: number): Promise<{ invoice: string; swapId: string; expiresAt: number }> {
    assertValidAmount(amountSats);
    if (!this.isAvailable()) throw new Error('Lightning is not available');

    // The payer funds a receive, so an RFQ failure here is always safe to retry on Satora.
    if (this.swapClient) {
      try {
        return await this.createInvoiceViaArkadeRfq(this.swapClient, amountSats);
      } catch (error) {
        console.warn('[lightning] Arkade receive failed, falling back to Satora', error);
      }
    }

    if (!this.satora || !this.wallet) throw new Error('Lightning is not available');
    const targetAddress = await this.wallet.getAddress();
    const result = await this.satora.createLightningToArkadeSwap({ targetAmountSats: amountSats, targetAddress });
    this.providerById.set(result.response.id, 'satora');
    return {
      invoice: result.response.bolt11_invoice,
      swapId: result.response.id,
      expiresAt: result.response.invoice_expires_at,
    };
  }

  private async createInvoiceViaArkadeRfq(
    client: SwapClient,
    amountSats: number,
  ): Promise<{ invoice: string; swapId: string; expiresAt: number }> {
    const swap = await client.receive({ via: 'lightning', amount: BigInt(amountSats) });
    this.latestSwapById.set(swap.id, swap);
    this.providerById.set(swap.id, 'arkade');
    return { invoice: swap.artifact.bolt11, swapId: swap.id, expiresAt: swap.expiresAt };
  }

  // Step 1 of a payment: get a verified quote from a provider (Arkade RFQ
  // first, Satora as fallback) without moving funds, so the user can see the
  // full cost before confirming.
  async preparePayment(invoice: string): Promise<LightningPaymentQuote> {
    assertValidAddress(invoice, 'invoice');
    if (!this.isAvailable()) throw new Error('Lightning is not available');
    const facts = decodeInvoice(invoice);
    this.dropExpiredQuotes();

    let quote: PreparedPayment | null = null;
    if (this.swapClient) {
      try {
        const request = await this.requestArkadeRfqSend(this.swapClient, invoice);
        quote = { provider: 'arkade', quoteId: request.quote.id, amount: request.fundAmount, request };
      } catch {
        // Nothing funded yet - safe to fall through to Satora below.
      }
    }
    if (!quote) {
      if (!this.satora || !this.arkProvider) throw new Error('Lightning is not available');
      const created = await this.satora.createArkadeToLightningSwap({ lightningInvoice: invoice });
      this.providerById.set(created.response.id, 'satora');
      const { signerPubkey } = await this.arkProvider.getInfo();
      const amount = verifySatoraSendQuote(created.response, {
        invoice: facts,
        refundPubkey: created.swapParams.publicKey,
        serverPubkey: hex.decode(signerPubkey),
      });
      quote = { provider: 'satora', quoteId: created.response.id, amount, response: created.response };
    }

    this.preparedPayments.set(quote.quoteId, { ...quote, preparedAt: Date.now() });
    return {
      quoteId: quote.quoteId,
      invoiceAmountSats: facts.amountSats,
      feeSats: quote.amount - facts.amountSats,
      totalSats: quote.amount,
    };
  }

  // Step 2: funds the quote from preparePayment(). Resolves once the swap
  // settles or refunds; if the caller stops waiting, the provider still
  // drives the refund in the background.
  async confirmPayment(quoteId: string): Promise<{ amount: number; preimage: string; txid: string }> {
    const quote = this.preparedPayments.get(quoteId);
    this.preparedPayments.delete(quoteId);
    if (!quote || Date.now() - quote.preparedAt > QUOTE_TTL_MS) {
      throw new Error('LIGHTNING_QUOTE_EXPIRED: review the payment again');
    }
    if (!this.wallet) throw new Error('Lightning is not available');
    if (quote.provider === 'arkade') {
      if (!this.swapClient) throw new Error('Lightning is not available');
      return this.fundAndAwaitArkadeRfqSend(this.swapClient, this.indexerProvider as IndexerProvider, quote.request);
    }
    if (!this.satora) throw new Error('Lightning is not available');
    return this.fundAndAwaitSatoraSend(this.satora, this.wallet, quote.response, quote.amount);
  }

  private dropExpiredQuotes(): void {
    for (const [id, quote] of this.preparedPayments) {
      if (Date.now() - quote.preparedAt > QUOTE_TTL_MS) this.preparedPayments.delete(id);
    }
  }

  private async fundAndAwaitSatoraSend(
    satora: SatoraClient,
    wallet: IWallet,
    response: { id: string; arkade_vhtlc_address: string },
    amount: number,
  ): Promise<{ amount: number; preimage: string; txid: string }> {
    const fundingTxid = await wallet.send({ address: response.arkade_vhtlc_address, amount });
    // The funding tx is this payment's row in the wallet's history; the claim
    // is Satora's tx and never appears there.
    await this.addKnownTxid(fundingTxid);

    const deadline = Date.now() + 5 * 60_000;
    let latestStatus = 'pending';
    let claimTxid: string | undefined;
    while (Date.now() < deadline) {
      const swap = await satora.getSwap(response.id, { updateStorage: true });
      latestStatus = swap.status;
      claimTxid = satoraClaimTxid(swap);
      if (SATORA_SETTLED_STATUSES.has(swap.status) || SATORA_FAILED_STATUSES.has(swap.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }

    if (SATORA_FAILED_STATUSES.has(latestStatus)) throw lightningPaymentFailed(latestStatus);
    if (!SATORA_SETTLED_STATUSES.has(latestStatus)) throw lightningPaymentPending(latestStatus);
    // Satora doesn't return the preimage; the claim txid is the available proof.
    return { amount, preimage: '', txid: claimTxid ?? fundingTxid };
  }

  // Quote only - no funds move, so this may fail over to Satora.
  private async requestArkadeRfqSend(client: SwapClient, invoice: string): Promise<ArkadeSendRequest> {
    const facts = decodeInvoice(invoice);
    const quote = await client.quote({ give: ARKADE_BTC, to: invoice });
    const fundAmount = Number(quote.give.amount);
    // The client only checks the quote covers the invoice; it has no upper bound.
    assertLightningFee(fundAmount, facts.amountSats);
    const preparation = client.preparationOf(quote.id);
    const lockupPkScript = preparation && 'lockup' in preparation ? preparation.lockup.pkScript : null;
    return { quote, fundAmount, paymentHash: facts.paymentHash, lockupPkScript };
  }

  // From here the swap is committed to this provider.
  private async fundAndAwaitArkadeRfqSend(
    client: SwapClient,
    indexerProvider: IndexerProvider,
    request: ArkadeSendRequest,
  ): Promise<{ amount: number; preimage: string; txid: string }> {
    const accepted = await client.accept(request.quote);
    this.latestSwapById.set(accepted.id, accepted);
    this.providerById.set(accepted.id, 'arkade');
    if (accepted.fundingTxid) await this.addKnownTxid(accepted.fundingTxid);

    const swap = await waitForFinishedSwap(client, accepted, SEND_SETTLE_TIMEOUT_MS);
    const fundingTxid = swap.fundingTxid ?? accepted.fundingTxid ?? '';
    await this.addKnownTxid(fundingTxid);
    if (SWAP_FAILED_OUTCOMES.has(swap.outcome)) throw lightningPaymentFailed(swap.outcome);
    if (swap.outcome !== 'paid') throw lightningPaymentPending(swap.outcome);
    return { amount: request.fundAmount, preimage: await this.readSendPreimage(indexerProvider, request), txid: fundingTxid };
  }

  // The preimage is read from the chain, not taken from the solver. The
  // invoice is already paid here, so a failed read must not report a failure.
  private async readSendPreimage(indexerProvider: IndexerProvider, request: ArkadeSendRequest): Promise<string> {
    if (!request.lockupPkScript) return '';
    try {
      const fate = await readLockupFate(indexerProvider, { swapPkScript: request.lockupPkScript, paymentHash: request.paymentHash });
      return fate.fate === 'claimed' ? hex.encode(fate.preimage) : '';
    } catch {
      return '';
    }
  }

  async getInvoiceStatus(swapId: string): Promise<{ status: string; completed: boolean; failed: boolean }> {
    if (!this.swapClient && !this.legacyManager && !this.satora) throw new Error('Lightning is not available');
    const provider = this.providerById.get(swapId);

    if (provider === 'satora' && this.satora) {
      const swap = await this.satora.getSwap(swapId, { updateStorage: true });
      const completed = SATORA_SETTLED_STATUSES.has(swap.status);
      const failed = SATORA_FAILED_STATUSES.has(swap.status);
      const claimTxid = satoraClaimTxid(swap);
      if (completed && claimTxid) await this.addKnownTxid(claimTxid);
      return { status: swap.status, completed, failed };
    }

    const clientSwap = this.latestSwapById.get(swapId);
    if (clientSwap) return this.clientSwapStatus(clientSwap);

    const swap = this.latestByRfqId.get(swapId);
    if (!swap) return { status: 'unknown', completed: false, failed: false };
    const completed = swap.state === 'settled';
    const failed = swap.state === 'failed' || swap.state === 'refunded';
    if (completed && swap.kind === 'lightning_receive' && swap.claimTxid) {
      await this.addKnownTxid(swap.claimTxid);
    }
    return { status: swap.state, completed, failed };
  }

  private async clientSwapStatus(swap: Swap): Promise<{ status: string; completed: boolean; failed: boolean }> {
    const completed = swap.outcome === 'claimed' || swap.outcome === 'paid';
    if (swap.outcome === 'claimed') await this.addKnownTxid((await this.receiveClaimTxid(swap.id)) ?? '');
    return { status: swap.outcome, completed, failed: SWAP_FAILED_OUTCOMES.has(swap.outcome) };
  }

  // A receive's claim is the tx that lands in this wallet's history. Only the
  // stored record keeps its txid, inside the corridor's profile.
  private async receiveClaimTxid(swapId: string): Promise<string | undefined> {
    const record = await this.swapRepository?.getSwapRecord(recordIdOf(swapId));
    if (record?.family !== 'rfq') return undefined;
    const claimTxid = record.profile.claimTxid;
    return typeof claimTxid === 'string' ? claimTxid : undefined;
  }

  async getKnownTxids(): Promise<Set<string>> {
    const key = txidsStorageKey(this.network ?? 'unknown', this.scope ?? '');
    const existing = (await this.store.get<string[]>(key)) ?? [];
    return new Set(existing);
  }

  private async addKnownTxid(txid: string): Promise<void> {
    if (!txid) return;
    const key = txidsStorageKey(this.network ?? 'unknown', this.scope ?? '');
    const existing = (await this.store.get<string[]>(key)) ?? [];
    if (existing.includes(txid)) return;
    await this.store.set(key, [...existing, txid]);
  }

  // Called once the solver funded a receive lockup. Everything is re-derived
  // from the persisted record so a retry after a restart behaves the same.
  private async claimLockup(
    swap: LightningReceiveSwap,
    vtxos: readonly LockupVtxo[],
    options: { partiallyClaimed: boolean },
  ): Promise<{ txid: string; amount: number }> {
    if (!this.wallet || !this.arkProvider || !this.swapStore) throw new Error('Lightning is not available');
    if (swap.kind !== 'lightning_receive' || !swap.lockup) {
      throw new Error(`swap ${swap.rfqId} is not a claimable receive lockup`);
    }
    // Legacy receives lock in a VHTLC; the library's other lockup kind (an
    // Arkade Script program) keeps no payout destination we can read here.
    const script = swap.lockup.script;
    if (!(script instanceof VHTLC.ScriptV2)) {
      throw new Error(`swap ${swap.rfqId}'s lockup is not a VHTLC this wallet can claim`);
    }
    const record = await this.swapStore.getRfqSwap(swap.rfqId);
    if (!record) throw new Error(`no stored record for receive swap ${swap.rfqId}`);
    const claimSecret = rfqClaimSecretOf(record);
    if (!claimSecret) throw new Error(`swap ${swap.rfqId} has no claim secret`);

    const receiver = await contractSigner(this.wallet, claimSecret.signingDescriptor);
    const preimage = await preimageForSwapRecord(this.wallet, claimSecret);
    const destinationPkScript = script.options.nonInteractiveParameters?.receiverPkScript;
    if (!destinationPkScript) {
      throw new Error(`swap ${swap.rfqId}'s covenant carries no payout destination`);
    }

    return pushClaim(this.arkProvider, {
      contract: script,
      receiver,
      preimage,
      vtxos,
      destinationPkScript,
      expectedAmount: swap.expectedAmount,
      partiallyClaimed: options.partiallyClaimed,
    });
  }

  // Satora auto-claims on its own and surfaces refunds here; there is no second
  // human to confirm with, so refunds always run.
  private handleSatoraActionRequired(swapId: string, actions: SwapActions): void {
    if (!this.satora) return;
    const isRefund = actions.actions.some((a) => a.id === 'refund_collaborative' || a.id === 'refund_unilateral');
    if (!isRefund) return;
    this.satora.refundSwap(swapId).catch(() => {
      // the SDK re-surfaces the action on its next tick
    });
  }
}

// Locking must never block on a provider that won't stop.
function withLockTimeout(stopping: Promise<unknown>): Promise<unknown> {
  return Promise.race([stopping, new Promise((resolve) => setTimeout(resolve, 3_000))]).catch(() => undefined);
}

// The client names an RFQ swap `rfq:<id>` and stores its record under the bare id.
function recordIdOf(swapId: string): string {
  return swapId.startsWith('rfq:') ? swapId.slice('rfq:'.length) : swapId;
}

function isFinished(swap: Swap): boolean {
  return swap.outcome === 'paid' || swap.outcome === 'claimed' || SWAP_FAILED_OUTCOMES.has(swap.outcome);
}

// Resolves with the swap once it is paid, claimed or failed, or as it stands at the deadline.
function waitForFinishedSwap(client: SwapClient, accepted: Swap, timeoutMs: number): Promise<Swap> {
  return new Promise((resolve) => {
    let latest = accepted;
    let finished = false;
    let stopUpdates: (() => void) | null = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      stopUpdates?.();
      resolve(latest);
    };
    const timer = setTimeout(finish, timeoutMs);
    // onUpdate replays every known swap's current outcome before streaming
    // changes, so it may finish before it returns.
    stopUpdates = client.onUpdate(({ swap }) => {
      if (swap.id !== accepted.id) return;
      latest = swap;
      if (isFinished(swap)) finish();
    });
    if (finished) stopUpdates();
  });
}
