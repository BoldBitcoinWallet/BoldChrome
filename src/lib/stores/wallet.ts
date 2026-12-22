import { writable, derived } from 'svelte/store';
import { storage } from '../services/storage';
import { deviceStore } from './device';
import { blockchain } from '../services/blockchain';
import { isTestnetNetworkKey } from '../services/mempoolApiBase';
import { hdWallet, type DerivedAddress as HDDerivedAddress, type HdState, type HDWalletConfig, type AccountXpubs, type AddressType, GAP_LIMIT } from '../services/hdwallet';
import { parseOutputDescriptor, masterFingerprintFromPubKey, type ParsedOutputDescriptor } from '../services/outputDescriptor';
import {
  clearTxHistory,
  cursorAfterPage,
  hasOpenCursor,
  loadTxHistory,
  mergeTransactions,
  reconcileCursors,
  saveTxHistory,
  TX_HISTORY_CAP,
  type TxCursorMap,
} from '../services/txHistory';
import {
  clearBalanceCache,
  loadBalanceCache,
  saveBalanceCache,
} from '../services/balanceCache';

const HD_DISCOVERY_STALE_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface Transaction {
  txid: string;
  timestamp: number;
  amount: number;
  fee: number;
  status: 'confirmed' | 'pending' | 'failed';
  type: 'send' | 'receive' | 'consolidation';
  address: string;
  from?: string;
  to?: string;
}

export interface DerivedAddress {
  address: string;
  path: string;
  index: number;
  type: 'legacy' | 'segwit-nested' | 'segwit-native';
  chain?: 'receive' | 'change';
  label?: string;
  balance?: string;
  lastUsed?: number;
}

export interface TaggedUTXO {
  txid: string;
  vout: number;
  value: number;
  address: string;
  derivationPath: string;
  status: { confirmed: boolean; block_height?: number };
}

export interface WalletState {
  address: string;
  addresses: DerivedAddress[];
  network: 'mainnet' | 'testnet';

  publicKey?: string;
  chainCode?: string;
  accountXpubs?: AccountXpubs;

  // HD state
  hdState?: HdState;

  // Aggregate balance (across all HD addresses)
  btc: string;
  usd: string;
  lastBalanceUpdate: number;

  // Merged transactions from all addresses
  transactions: Transaction[];
  lastTxUpdate: number;
  hasMoreTransactions: boolean;
  /** Per-address Esplora cursor. Null means that address has no older page. */
  txCursors: TxCursorMap;

  // Tagged UTXOs (each knows its source address + derivation path)
  utxos: TaggedUTXO[];

  isLoading: boolean;
  isLoadingMoreTransactions: boolean;
  error?: string;

  isWatchOnly: boolean;
  pairedDevices?: string[];
}

const initialState: WalletState = {
  address: '',
  addresses: [],
  network: 'mainnet',
  btc: '0',
  usd: '0',
  lastBalanceUpdate: 0,
  transactions: [],
  lastTxUpdate: 0,
  hasMoreTransactions: true,
  txCursors: {},
  utxos: [],
  isLoading: false,
  isLoadingMoreTransactions: false,
  isWatchOnly: true,
};

/**
 * Wallet store
 */
export const walletStore = writable<WalletState>(initialState);

// Derived stores
export const balance = derived(walletStore, $wallet => ({
  btc: $wallet.btc,
  usd: $wallet.usd
}));

export const transactionList = derived(walletStore, $wallet => $wallet.transactions);

/** While switching address script type, mirrors the target type so the UI highlights before hdState updates */
export type AddressTypeOption = 'segwit-native' | 'segwit-nested' | 'legacy';
export const addressTypeUISelection = writable<AddressTypeOption | null>(null);

/**
 * Reset wallet to unpaired state (clear pairing data from storage and store)
 */
export async function resetWallet() {
  // In-flight refresh or paging must not write the wallet back after this.
  refreshGeneration += 1;
  blockchain.setProviderEntries([]);
  blockchain.clearCache();
  await storage.remove([
    'publicKey',
    'chainCode',
    'accountXpubs',
    'accountXpubsMainnet',
    'accountXpubsTestnet',
    'address',
    'addresses',
    'hdState',
    'network',
    'pairedDevices',
    'pinHash',
    'sessionToken',
    'pairedAt',
    'keyshare',
    'devicePrivateKey',
    'mempoolProvidersMainnet',
    'mempoolProvidersTestnet',
    'mempoolMainnetUrl',
    'mempoolProvidersChosen',
    'boldBindPairingCode',
  ]);
  await clearTxHistory();
  await clearBalanceCache();
  walletStore.set({
    ...initialState,
    address: '',
    addresses: [],
    publicKey: undefined,
    chainCode: undefined,
    accountXpubs: undefined,
    hdState: undefined,
    btc: '0',
    usd: '0',
    lastBalanceUpdate: 0,
    transactions: [],
    lastTxUpdate: 0,
    hasMoreTransactions: false,
    txCursors: {},
    utxos: [],
    isLoading: false,
    isLoadingMoreTransactions: false,
    error: undefined,
    pairedDevices: [],
  });
  addressTypeUISelection.set(null);
  deviceStore.update(store => ({
    ...store,
    pairedDevices: [],
    pairing: { isPaired: false, pairingStatus: 'idle' },
  }));
}

/**
 * Initialize wallet store from storage
 */
export async function initializeWalletStore() {
  const address = await storage.get<string>('address');
  const publicKey = await storage.get<string>('publicKey');
  const chainCode = await storage.get<string>('chainCode');
  const network = await readWalletNetwork();
  const accountXpubs = await loadAccountXpubs(network);
  const addressesJson = await storage.get<string>('addresses');
  const addresses: DerivedAddress[] = addressesJson ? JSON.parse(addressesJson) : [];
  const hdStateJson = await storage.get<string>('hdState');
  const hdState: HdState | undefined = hdStateJson ? JSON.parse(hdStateJson) : undefined;

  blockchain.setNetwork(network);
  if (address) await blockchain.loadAndApplyProviders(network);
  else blockchain.setProviderEntries([], network);

  walletStore.update(state => ({
    ...state,
    address: address || '',
    publicKey: publicKey ?? undefined,
    chainCode: chainCode ?? undefined,
    accountXpubs,
    addresses,
    hdState,
    network
  }));
  await hydrateBalanceCache();
  await hydrateTxHistory();
}

async function readWalletNetwork(): Promise<WalletState['network']> {
  const network = await storage.get<string>('network');
  return isTestnetNetworkKey(network || '') ? 'testnet' : 'mainnet';
}

/** Load the saved pool before any scan, refresh or page request, including non-popup callers. */
async function prepareWalletLookups(network: WalletState['network']): Promise<boolean> {
  if (network !== await readWalletNetwork() || network !== getStoreValue().network) return false;
  blockchain.setNetwork(network);
  await blockchain.loadAndApplyProviders(network);
  return blockchain.hasProvidersFor(network);
}

function checkLookupNetwork(network: WalletState['network']): void {
  if (network !== getStoreValue().network || !blockchain.hasProvidersFor(network)) {
    throw new Error('Wallet network or lookup servers changed.');
  }
}

function accountXpubsStorageKey(
  network: WalletState['network'],
): 'accountXpubsMainnet' | 'accountXpubsTestnet' {
  return network === 'testnet' ? 'accountXpubsTestnet' : 'accountXpubsMainnet';
}

function parseAccountXpubs(raw: string | null): AccountXpubs | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as AccountXpubs;
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function xpubsMatchNetwork(
  xpubs: AccountXpubs | undefined,
  network: WalletState['network'],
): boolean {
  const sample = xpubs?.legacy || xpubs?.['segwit-nested'] || xpubs?.['segwit-native'];
  if (!sample) return true;
  return network === 'testnet' ? sample.startsWith('tpub') : sample.startsWith('xpub');
}

async function persistAccountXpubs(
  network: WalletState['network'],
  xpubs: AccountXpubs | undefined,
): Promise<void> {
  if (!xpubs || !Object.keys(xpubs).length) {
    await storage.remove([accountXpubsStorageKey(network), 'accountXpubs']);
    return;
  }
  const raw = JSON.stringify(xpubs);
  await storage.set(accountXpubsStorageKey(network), raw);
  await storage.set('accountXpubs', raw);
}

async function loadAccountXpubs(
  network?: WalletState['network'],
): Promise<AccountXpubs | undefined> {
  const chain = network ?? (await readWalletNetwork());
  const stored = parseAccountXpubs(await storage.get<string>(accountXpubsStorageKey(chain)));
  if (stored && xpubsMatchNetwork(stored, chain)) return stored;

  const legacy = parseAccountXpubs(await storage.get<string>('accountXpubs'));
  if (legacy && xpubsMatchNetwork(legacy, chain)) {
    await storage.set(accountXpubsStorageKey(chain), JSON.stringify(legacy));
    return legacy;
  }
  return undefined;
}

export function hasWatchOnlyHdMaterial(state: {
  chainCode?: string;
  accountXpubs?: AccountXpubs;
}): boolean {
  if (state.chainCode) return true;
  const xpubs = state.accountXpubs;
  return !!(xpubs?.legacy || xpubs?.['segwit-nested'] || xpubs?.['segwit-native']);
}

async function buildHdConfig(addressType?: AddressType): Promise<HDWalletConfig | null> {
  const publicKey = (await storage.get<string>('publicKey')) || '';
  const chainCode = (await storage.get<string>('chainCode')) || '';
  const network = await readWalletNetwork();
  const accountXpubs = await loadAccountXpubs();
  const config: HDWalletConfig = { publicKey, chainCode, network, accountXpubs };
  if (addressType && !hdWallet.canDerive(config, addressType)) return null;
  if (!addressType && !hasWatchOnlyHdMaterial({ chainCode, accountXpubs })) return null;
  return config;
}

/**
 * Update balance
 */
export function updateBalance(btc: string, usd: string) {
  walletStore.update(state => ({
    ...state,
    btc,
    usd,
    lastBalanceUpdate: Date.now()
  }));
}

/**
 * Update transactions
 */
export function updateTransactions(transactions: Transaction[]) {
  walletStore.update(state => ({
    ...state,
    transactions,
    lastTxUpdate: Date.now()
  }));
}

/**
 * Add new transaction
 */
export function addTransaction(tx: Transaction) {
  walletStore.update(state => ({
    ...state,
    transactions: [tx, ...state.transactions],
    lastTxUpdate: Date.now()
  }));
}

/**
 * Set loading state
 */
export function setLoading(isLoading: boolean) {
  walletStore.update(state => ({
    ...state,
    isLoading
  }));
}

/**
 * Set error
 */
export function setError(error?: string) {
  walletStore.update(state => ({
    ...state,
    error
  }));
}

/**
 * Save address to storage and set as active
 */
export async function setAddress(address: string, network?: 'mainnet' | 'testnet') {
  walletStore.update(state => ({
    ...state,
    address,
    network: network || state.network
  }));

  await storage.set('address', address);
  if (network) {
    await storage.set('network', network);
  }

  // Refresh data for new address
  await refreshWalletData();
}

/** Pairing and discovery persist their selection locally without triggering a refresh. */
async function saveAddresses(addresses: DerivedAddress[], selected?: string) {
  await storage.set('addresses', JSON.stringify(addresses));
  if (selected) await storage.set('address', selected);
  walletStore.update(state => ({
    ...state,
    address: selected ?? state.address,
    addresses
  }));
}

/** Update the addresses list from the mobile wallet. */
export async function updateAddresses(addresses: DerivedAddress[]) {
  await saveAddresses(addresses);

  // If no address is selected, select the first one
  const currentAddress = await storage.get<string>('address');
  if (!currentAddress && addresses.length > 0) {
    await setAddress(addresses[0].address);
  }
}

/**
 * Add or update a single address in the list
 */
export async function updateAddress(addressData: DerivedAddress) {
  walletStore.update(state => {
    const addresses = [...state.addresses];
    const index = addresses.findIndex(a => a.address === addressData.address);
    
    if (index >= 0) {
      addresses[index] = addressData;
    } else {
      addresses.push(addressData);
    }

    return {
      ...state,
      addresses
    };
  });

  // Persist to storage
  const addressesJson = await storage.get<string>('addresses');
  const addresses: DerivedAddress[] = addressesJson ? JSON.parse(addressesJson) : [];
  const index = addresses.findIndex(a => a.address === addressData.address);
  if (index >= 0) {
    addresses[index] = addressData;
  } else {
    addresses.push(addressData);
  }
  await storage.set('addresses', JSON.stringify(addresses));
}

/**
 * Set paired mobile devices
 */
export function setPairedDevices(devices: string[]) {
  walletStore.update(state => ({
    ...state,
    pairedDevices: devices
  }));
}

/**
 * Update wallet from pairing response data
 * Called when mobile device sends public key via QR
 * Supports both full pairing (with chain code) and simple pairing (just public key)
 */
export async function updateWalletFromPairing(data: {
  publicKey: string;
  chainCode?: string;
  deviceId?: string;
  network?: 'mainnet' | 'testnet';
  address?: string;
  addresses?: DerivedAddress[];
  isRawKey?: boolean;
}) {
  // Validate data
  if (!data.publicKey) {
    throw new Error('No public key provided in pairing response');
  }

  // Store public key
  await storage.set('publicKey', data.publicKey);

  // New bind replaces any previous watch-only material.
  await storage.remove([
    'accountXpubs',
    'accountXpubsMainnet',
    'accountXpubsTestnet',
    'address',
    'addresses',
    'hdState',
  ]);

  // Store chain code if provided (legacy bind). Spec v2 binds omit it.
  if (data.chainCode) {
    await storage.set('chainCode', data.chainCode);
  } else {
    await storage.remove('chainCode');
  }

  // Set network if provided
  const network = isTestnetNetworkKey(data.network || '') ? 'testnet' : 'mainnet';
  blockchain.setNetwork(network);
  blockchain.setProviderEntries([], network);
  await storage.set('network', network);

  // Add device to paired devices list
  const deviceId = data.deviceId || 'mobile-wallet';
  const pairedDevices = [deviceId];
  await storage.set('pairedDevices', JSON.stringify(pairedDevices));

  // Update wallet store
  walletStore.set({
    ...initialState,
    publicKey: data.publicKey,
    chainCode: data.chainCode || undefined,
    network,
    pairedDevices
  });

  console.log('[Wallet] Paired with device:', deviceId);
  
  // If addresses were provided directly, use them
  if (data.addresses && data.addresses.length > 0) {
    await saveAddresses(data.addresses, data.address || data.addresses[0].address);
    return;
  }

  // If a single address was provided
  if (data.address) {
    const addr: DerivedAddress = {
      address: data.address,
      path: "m/84'/0'/0'/0/0",
      index: 0,
      type: data.address.startsWith('bc1') ? 'segwit-native' : 
            data.address.startsWith('3') ? 'segwit-nested' : 'legacy'
    };
    await saveAddresses([addr], data.address);
    return;
  }

  // Legacy bind includes master chaincode and can derive immediately.
  // Spec v2 bind stores the pubkey only; the same response QR then imports account xpubs.
  if (data.chainCode) {
    await deriveInitialAddresses();
  } else {
    console.log('[Wallet] Bound without chain code; waiting for watch-only account xpubs from the bind QR');
  }
}

/** Clear pairing material without wiping the PIN, so a failed bind can be retried. */
export async function clearPairingData() {
  blockchain.setProviderEntries([]);
  await storage.remove([
    'publicKey',
    'chainCode',
    'accountXpubs',
    'accountXpubsMainnet',
    'accountXpubsTestnet',
    'address',
    'addresses',
    'hdState',
    'network',
    'pairedDevices',
  ]);
  await clearTxHistory();
  walletStore.update(state => ({
    ...state,
    address: '',
    addresses: [],
    publicKey: undefined,
    chainCode: undefined,
    accountXpubs: undefined,
    hdState: undefined,
    pairedDevices: [],
    btc: '0',
    usd: '0',
    transactions: [],
    txCursors: {},
    hasMoreTransactions: true,
    utxos: [],
  }));
}

/**
 * Import a Bold watch-only output descriptor and derive HD addresses from its account xpub.
 */
export async function importOutputDescriptor(raw: string): Promise<ParsedOutputDescriptor> {
  const parsed = parseOutputDescriptor(raw);
  const publicKey = await storage.get<string>('publicKey');
  if (!publicKey) {
    throw new Error('Bind the Bold mobile wallet first, then scan the output descriptor.');
  }

  const expectedFingerprint = masterFingerprintFromPubKey(publicKey);
  if (parsed.fingerprint !== expectedFingerprint) {
    throw new Error(
      'This output descriptor does not match the bound wallet. Scan a descriptor from the same Bold app.'
    );
  }
  if (parsed.network !== await readWalletNetwork()) {
    throw new Error('Choose a descriptor for the current wallet network.');
  }

  const existing = (await loadAccountXpubs(parsed.network)) || {};
  const accountXpubs: AccountXpubs = {
    ...existing,
    [parsed.addressType]: parsed.accountXpub,
  };
  await persistAccountXpubs(parsed.network, accountXpubs);
  await storage.set('network', parsed.network);
  blockchain.setNetwork(parsed.network);

  walletStore.update(state => ({
    ...state,
    accountXpubs,
    network: parsed.network,
  }));

  // Adding another format must not replace a discovered wallet with index zero.
  if (!getStoreValue().hdState) await deriveInitialAddresses();
  return parsed;
}

async function saveAccountXpubs(
  network: WalletState['network'],
  xpubs: AccountXpubs,
  activate: boolean,
): Promise<void> {
  if (!Object.keys(xpubs).length) return;
  const raw = JSON.stringify(xpubs);
  await storage.set(accountXpubsStorageKey(network), raw);
  if (activate) await storage.set('accountXpubs', raw);
}

function networkFromDescriptors(
  raws: string[] | undefined,
): WalletState['network'] | undefined {
  const raw = raws?.map(item => item.trim()).find(Boolean);
  if (!raw) return undefined;
  try {
    return parseOutputDescriptor(raw).network;
  } catch {
    return undefined;
  }
}

export async function importOutputDescriptors(
  raws: string[],
  activeRaws?: string[],
): Promise<void> {
  const descriptors = raws.map(r => r.trim()).filter(Boolean);
  if (!descriptors.length) {
    throw new Error('Bind QR did not include a watch-only output descriptor');
  }
  const publicKey = await storage.get<string>('publicKey');
  if (!publicKey) {
    throw new Error('Bind the Bold mobile wallet first, then import output descriptors.');
  }
  const expectedFingerprint = masterFingerprintFromPubKey(publicKey);
  const parsedDescriptors = descriptors.map(raw => parseOutputDescriptor(raw));
  const byNetwork = new Map<WalletState['network'], AccountXpubs>();

  for (const parsed of parsedDescriptors) {
    if (parsed.fingerprint !== expectedFingerprint) {
      throw new Error(
        'This output descriptor does not match the bound wallet. Scan a descriptor from the same Bold app.'
      );
    }
    const current = byNetwork.get(parsed.network) || {};
    current[parsed.addressType] = parsed.accountXpub;
    byNetwork.set(parsed.network, current);
  }

  let active = networkFromDescriptors(activeRaws);
  if (active && !byNetwork.has(active)) active = undefined;
  if (!active && byNetwork.size === 1) active = [...byNetwork.keys()][0];
  const storedNetwork = await readWalletNetwork();
  if (!active && byNetwork.has(storedNetwork)) active = storedNetwork;
  if (!active && byNetwork.has('mainnet')) active = 'mainnet';
  if (!active) active = [...byNetwork.keys()][0];
  if (!active) {
    throw new Error('Bind QR did not include a watch-only output descriptor');
  }

  for (const [network, xpubs] of byNetwork) {
    const existing = (await loadAccountXpubs(network)) || {};
    await saveAccountXpubs(network, { ...existing, ...xpubs }, network === active);
  }

  await storage.set('network', active);
  blockchain.setNetwork(active);
  const accountXpubs = (await loadAccountXpubs(active)) || byNetwork.get(active);
  walletStore.update(state => ({
    ...state,
    accountXpubs,
    network: active,
  }));
  await deriveInitialAddresses();
}

/**
 * Derive initial addresses from public key.
 * Bootstrap one receive address per available script type, locally only.
 */
export async function deriveInitialAddresses() {
  const config = await buildHdConfig();
  if (!config) {
    console.error('[Wallet] Cannot derive addresses: missing watch-only HD material');
    return;
  }

  try {
    console.log('[Wallet] Deriving bootstrap addresses from available watch-only material...');

    const derived = hdWallet.deriveAllTypes(config, 1);

    const addresses: DerivedAddress[] = [
      ...derived.segwitNative.map(addr => ({ ...addr, type: 'segwit-native' as const, chain: 'receive' as const })),
      ...derived.segwitNested.map(addr => ({ ...addr, type: 'segwit-nested' as const, chain: 'receive' as const })),
      ...derived.legacy.map(addr => ({ ...addr, type: 'legacy' as const, chain: 'receive' as const }))
    ];

    if (!addresses.length) {
      console.error('[Wallet] No address types could be derived from current watch-only material');
      return;
    }

    console.log('[Wallet] Derived', addresses.length, 'addresses');
    await saveAddresses(addresses, addresses[0].address);
  } catch (error) {
    console.error('[Wallet] Address derivation error:', error);
    throw new Error(`Failed to derive addresses: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

/**
 * Run gap-limit HD discovery for the active address type.
 * Scans the blockchain for used addresses, updates hdState & address list.
 */
/**
 * @returns `true` if discovery actually ran (and refreshed data), `false` if skipped.
 */
export async function runHdDiscovery(force = false, overrideAddressType?: 'segwit-native' | 'segwit-nested' | 'legacy'): Promise<boolean> {
  const hdStateJson = await storage.get<string>('hdState');
  const existing: HdState | null = hdStateJson ? JSON.parse(hdStateJson) : null;

  const addressType = overrideAddressType || existing?.addressType ||
    getStoreValue().addresses[0]?.type || 'segwit-native';
  const config = await buildHdConfig(addressType);
  if (!config || !(await prepareWalletLookups(config.network))) return false;

  if (!overrideAddressType && !force && existing?.discoveryDone) {
    const age = Date.now() - (existing.discoveryLastAt || 0);
    if (age < HD_DISCOVERY_STALE_MS) {
      console.log('[Wallet] HD discovery still fresh, skipping');
      return false;
    }
  }

  console.log('[Wallet] Running HD discovery for', addressType);

  const getStats = async (address: string) => {
    checkLookupNetwork(config.network);
    const stats = await blockchain.getAddressStats(address);
    return { tx_count: stats.chain_stats.tx_count + stats.mempool_stats.tx_count };
  };

  const result = await hdWallet.discoverIndexes(config, addressType, getStats);
  checkLookupNetwork(config.network);

  const newHdState: HdState = {
    externalIndex: result.externalNext,
    changeIndex: result.changeNext,
    maxUsedExternal: result.maxUsedExternal,
    discoveryDone: true,
    discoveryLastAt: Date.now(),
    addressType,
  };

  await storage.set('hdState', JSON.stringify(newHdState));

  // Derive the full address set from discovered indexes
  const externalEnd = Math.max(result.externalNext, result.maxUsedExternal);
  const changeEnd = result.changeNext;
  const allAddrs = hdWallet.deriveHdAddresses(config, addressType, externalEnd, changeEnd > 0 ? changeEnd - 1 : -1);

  const addresses: DerivedAddress[] = allAddrs.map(a => ({
    ...a,
    type: addressType,
  }));

  const receiveAddr = addresses.find(a => a.chain === 'receive' && a.index === result.externalNext);
  await saveAddresses(addresses, receiveAddr?.address);

  walletStore.update(s => ({
    ...s,
    ...(s.hdState?.addressType !== addressType && {
      btc: '0',
      usd: '0',
      lastBalanceUpdate: 0,
      transactions: [],
      txCursors: {},
      hasMoreTransactions: true,
      utxos: [],
    }),
    hdState: newHdState
  }));
  console.log('[Wallet] HD discovery complete:', newHdState);

  // Re-aggregate balance/txs/UTXOs now that the full address set is known
  await refreshWalletData();
  return true;
}

export type NetworkSwitchResult = 'ready' | 'need-descriptors' | 'need-providers';

async function clearActiveChainState(): Promise<void> {
  await storage.remove(['address', 'addresses', 'hdState']);
  walletStore.update(state => ({
    ...state,
    address: '',
    addresses: [],
    hdState: undefined,
    btc: '0',
    usd: '0',
    lastBalanceUpdate: 0,
    transactions: [],
    lastTxUpdate: 0,
    hasMoreTransactions: true,
    txCursors: {},
    utxos: [],
    isLoading: false,
    error: undefined,
  }));
}

/**
 * Switch Mainnet / Testnet4 the way the phone does: persist the chain, load
 * that chain's watch-only material and lookup servers, then rediscover.
 */
export async function switchNetwork(
  next: WalletState['network'],
): Promise<NetworkSwitchResult> {
  const current = await readWalletNetwork();
  const state = getStoreValue();
  if (state.accountXpubs) {
    await storage.set(accountXpubsStorageKey(current), JSON.stringify(state.accountXpubs));
  }
  if (next === current && next === state.network) {
    return hasWatchOnlyHdMaterial(state) ? 'ready' : 'need-descriptors';
  }

  await storage.set('network', next);
  blockchain.setNetwork(next);
  blockchain.setProviderEntries([], next);

  const accountXpubs = await loadAccountXpubs(next);
  await clearActiveChainState();
  walletStore.update(s => ({
    ...s,
    network: next,
    accountXpubs,
  }));
  if (accountXpubs) await persistAccountXpubs(next, accountXpubs);
  else await storage.remove('accountXpubs');

  const material = {
    chainCode: state.chainCode,
    accountXpubs,
  };
  if (!hasWatchOnlyHdMaterial(material)) return 'need-descriptors';

  await deriveInitialAddresses();
  const providers = await blockchain.loadAndApplyProviders(next);
  return providers.length ? 'ready' : 'need-providers';
}

export async function isDevDebugEnabled(): Promise<boolean> {
  return (await storage.get<boolean>('devDebugEnabled')) === true;
}

export async function setDevDebugEnabled(enabled: boolean): Promise<void> {
  await storage.set('devDebugEnabled', enabled);
}

/**
 * Switch the active address type, re-run HD discovery, and refresh wallet data.
 */
export async function switchAddressType(newType: AddressTypeOption): Promise<void> {
  const state = getStoreValue();
  if (!state.hdState || state.hdState.addressType === newType) return;
  if (!hdWallet.canDerive(
    {
      publicKey: state.publicKey || '',
      chainCode: state.chainCode || '',
      network: state.network,
      accountXpubs: state.accountXpubs,
    },
    newType
  )) {
    throw new Error(
      'Scan the matching output descriptor from the Bold app to watch this address format.'
    );
  }

  addressTypeUISelection.set(newType);

  try {
    const ran = await runHdDiscovery(true, newType);
    if (!ran) {
      throw new Error('Could not switch address format right now.');
    }
  } catch (err) {
    console.error('[Wallet] switchAddressType failed:', err);
    throw err;
  } finally {
    addressTypeUISelection.set(null);
  }
}

/**
 * Get the current receive address (at externalIndex).
 */
export function getCurrentReceiveAddress(): DerivedAddress | null {
  const state = getStoreValue();
  if (!state.hdState) return null;
  const config: HDWalletConfig = {
    publicKey: state.publicKey || '',
    chainCode: state.chainCode || '',
    network: state.network,
    accountXpubs: state.accountXpubs,
  };
  if (!hdWallet.canDerive(config, state.hdState.addressType)) return null;
  const [addr] = hdWallet.deriveAddresses(config, state.hdState.addressType, 1, state.hdState.externalIndex, 0);
  return addr ? { ...addr, type: state.hdState.addressType, chain: 'receive' } : null;
}

/**
 * Get the next change address (at changeIndex).
 */
export function getNextChangeAddress(): DerivedAddress | null {
  const state = getStoreValue();
  if (!state.hdState) return null;
  const config: HDWalletConfig = {
    publicKey: state.publicKey || '',
    chainCode: state.chainCode || '',
    network: state.network,
    accountXpubs: state.accountXpubs,
  };
  if (!hdWallet.canDerive(config, state.hdState.addressType)) return null;
  const [addr] = hdWallet.deriveAddresses(config, state.hdState.addressType, 1, state.hdState.changeIndex, 1);
  return addr ? { ...addr, type: state.hdState.addressType, chain: 'change' } : null;
}

function activeAddressType(state: WalletState): string | undefined {
  return state.hdState?.addressType ?? state.addresses[0]?.type;
}

/** Paint the last complete balance until a fresh snapshot lands. */
async function hydrateBalanceCache(): Promise<void> {
  const state = getStoreValue();
  if (state.lastBalanceUpdate) return;
  const addressType = activeAddressType(state);
  if (!addressType || !state.addresses.length) return;
  const saved = await loadBalanceCache(
    state.network,
    addressType,
    state.addresses.map((a) => a.address),
  );
  if (!saved) return;
  walletStore.update((current) => {
    if (
      current.lastBalanceUpdate ||
      current.network !== state.network ||
      activeAddressType(current) !== addressType
    ) {
      return current;
    }
    return {
      ...current,
      btc: saved.btc,
      usd: saved.usd,
      lastBalanceUpdate: saved.savedAt,
    };
  });
}

async function hydrateTxHistory(): Promise<void> {
  const state = getStoreValue();
  if (state.transactions.length) return;
  const addressType = activeAddressType(state);
  if (!addressType) return;
  const saved = await loadTxHistory(state.network, addressType);
  if (!saved?.transactions.length) return;
  walletStore.update(current => {
    if (
      current.transactions.length ||
      current.network !== state.network ||
      activeAddressType(current) !== addressType
    ) {
      return current;
    }
    const txCursors: TxCursorMap = {};
    for (const addr of current.addresses) {
      if (addr.address in saved.cursors) txCursors[addr.address] = saved.cursors[addr.address];
    }
    return {
      ...current,
      transactions: saved.transactions,
      txCursors,
      hasMoreTransactions: hasOpenCursor(txCursors),
      lastTxUpdate: saved.savedAt,
    };
  });
}

async function persistTxHistory(state: WalletState): Promise<void> {
  const addressType = activeAddressType(state);
  if (!addressType) return;
  await saveTxHistory(state.network, {
    addressType,
    transactions: state.transactions,
    cursors: state.txCursors,
    savedAt: state.lastTxUpdate || Date.now(),
  });
}

function getStoreValue(): WalletState {
  let val: WalletState = initialState;
  walletStore.subscribe(s => { val = s; })();
  return val;
}

/** Map raw mempool.space tx to our Transaction format (single-address, for fetchMore). */
function mapRawTxToTransaction(tx: any, currentAddress: string): Transaction {
  return mapRawTxMultiAddress(tx, new Set([currentAddress]));
}

/** Map raw mempool.space tx considering multiple wallet addresses. */
function mapRawTxMultiAddress(tx: any, walletAddresses: Set<string>): Transaction {
  const receivedByUs = tx.vout
    .filter((v: any) => walletAddresses.has(v.scriptpubkey_address))
    .reduce((sum: number, v: any) => sum + v.value, 0);

  const sentFromUs = tx.vin
    .filter((v: any) => walletAddresses.has(v.prevout?.scriptpubkey_address))
    .reduce((sum: number, v: any) => sum + (v.prevout?.value || 0), 0);

  const sentToOthers = tx.vout
    .filter((v: any) => v.scriptpubkey_address && !walletAddresses.has(v.scriptpubkey_address))
    .reduce((sum: number, v: any) => sum + v.value, 0);

  const netAmount = receivedByUs - sentFromUs;

  // If all inputs and outputs belong to us, it's a consolidation
  const allInputsOurs = tx.vin.every((v: any) => walletAddresses.has(v.prevout?.scriptpubkey_address));
  const allOutputsOurs = tx.vout.every((v: any) => walletAddresses.has(v.scriptpubkey_address));
  const isConsolidation = allInputsOurs && allOutputsOurs;

  const type: Transaction['type'] = isConsolidation
    ? 'consolidation'
    : netAmount > 0
      ? 'receive'
      : 'send';

  const amount =
    type === 'consolidation'
      ? receivedByUs
      : type === 'receive'
        ? receivedByUs
        : sentToOthers > 0
          ? sentToOthers
          : Math.abs(netAmount);

  const firstOurAddress = tx.vout?.find((v: any) => walletAddresses.has(v.scriptpubkey_address))?.scriptpubkey_address
    || Array.from(walletAddresses)[0];
  const recipientVout = tx.vout?.find((v: any) => v.scriptpubkey_address && !walletAddresses.has(v.scriptpubkey_address));
  const senderVin = tx.vin?.find((v: any) => v.prevout?.scriptpubkey_address && !walletAddresses.has(v.prevout.scriptpubkey_address));

  return {
    txid: tx.txid,
    timestamp: tx.status.block_time || Math.floor(Date.now() / 1000),
    amount,
    fee: tx.fee || 0,
    status: tx.status.confirmed ? 'confirmed' : 'pending',
    type,
    address: firstOurAddress,
    from: type === 'receive' ? senderVin?.prevout?.scriptpubkey_address : firstOurAddress,
    to: type === 'send' ? recipientVout?.scriptpubkey_address : firstOurAddress,
  };
}

/**
 * Refresh wallet data from blockchain API.
 * Aggregates balance, transactions, and UTXOs across all HD addresses.
 */
export async function refreshWalletData() {
  const generation = ++refreshGeneration;
  const { addresses, network } = getStoreValue();
  const stale = () =>
    generation !== refreshGeneration ||
    getStoreValue().addresses !== addresses ||
    getStoreValue().network !== network;
  if (!addresses.length) {
    walletStore.update(state => ({
      ...state,
      isLoading: false,
      error: 'No wallet addresses configured'
    }));
    return;
  }

  if (!(await prepareWalletLookups(network))) return;
  walletStore.update(state => ({
    ...state, isLoading: true, error: undefined
  }));
  await hydrateBalanceCache();
  await hydrateTxHistory();
  const allAddressStrings = new Set(addresses.map(a => a.address));

  try {
    // Commit only a complete snapshot. A failed lookup is not a zero balance.
    let totalConfirmed = 0;
    let totalUnconfirmed = 0;
    for (const addr of addresses) {
      checkLookupNetwork(network);
      const stats = await blockchain.getAddressStats(addr.address);
      totalConfirmed += stats.chain_stats.funded_txo_sum - stats.chain_stats.spent_txo_sum;
      totalUnconfirmed += stats.mempool_stats.funded_txo_sum - stats.mempool_stats.spent_txo_sum;
    }

    const balanceSats = totalConfirmed + totalUnconfirmed;
    if (!Number.isSafeInteger(balanceSats) || balanceSats < 0) throw new Error('Invalid balance');
    const balanceBTC = (balanceSats / 100_000_000).toFixed(8);
    checkLookupNetwork(network);
    const price = await blockchain.getBitcoinPrice();
    const balanceUSD = (parseFloat(balanceBTC) * price).toFixed(2);

    const fresh: Transaction[] = [];
    const seen = new Set<string>();
    const firstCursors: TxCursorMap = {};
    for (const addr of addresses) {
      checkLookupNetwork(network);
      const txHistory = await blockchain.getTransactions(addr.address);
      firstCursors[addr.address] = cursorAfterPage(txHistory);
      for (const rawTx of txHistory) {
        if (seen.has(rawTx.txid)) continue;
        seen.add(rawTx.txid);
        fresh.push(mapRawTxMultiAddress(rawTx, allAddressStrings));
      }
    }

    // Aggregate UTXOs with address/path tagging
    const taggedUtxos: TaggedUTXO[] = [];
    for (const addr of addresses) {
      checkLookupNetwork(network);
      const utxos = await blockchain.getUTXOs(addr.address);
      for (const u of utxos) {
        taggedUtxos.push({
          txid: u.txid,
          vout: u.vout,
          value: u.value,
          address: addr.address,
          derivationPath: addr.path,
          status: u.status,
        });
      }
    }

    checkLookupNetwork(network);
    if (stale()) {
      if (generation === refreshGeneration) {
        walletStore.update(state => ({ ...state, isLoading: false }));
      }
      return;
    }
    const updatedAt = Date.now();
    let saved: WalletState | null = null;
    walletStore.update(state => {
      if (generation !== refreshGeneration) return state;
      if (state.addresses !== addresses || state.network !== network) {
        return { ...state, isLoading: false };
      }
      const merged = mergeTransactions(state.transactions, fresh);
      const txCursors = reconcileCursors(
        addresses.map(addr => addr.address),
        state.txCursors,
        firstCursors,
        new Set(merged.map(tx => tx.txid)),
      );
      const next = {
        ...state,
        btc: balanceBTC,
        usd: balanceUSD,
        lastBalanceUpdate: updatedAt,
        transactions: merged,
        lastTxUpdate: updatedAt,
        txCursors,
        hasMoreTransactions: hasOpenCursor(txCursors),
        utxos: taggedUtxos,
        isLoading: false,
        error: undefined,
      };
      saved = next;
      return next;
    });
    const snapshot = saved as WalletState | null;
    if (snapshot && !stale()) {
      await persistTxHistory(snapshot);
      const type = activeAddressType(snapshot);
      if (type) {
        await saveBalanceCache(snapshot.network, {
          addressType: type,
          addresses: snapshot.addresses.map((a) => a.address),
          btc: snapshot.btc,
          usd: snapshot.usd,
          savedAt: snapshot.lastBalanceUpdate,
        });
      }
    }
  } catch {
    if (generation !== refreshGeneration) return;
    walletStore.update(state => ({
      ...state,
      isLoading: false,
      ...(state.addresses === addresses && state.network === network
        ? { error: 'Could not refresh all wallet data. Check your network providers.' }
        : {}),
    }));
  }
}

/** One older page at a time, even if scroll events arrive together. */
let paging = false;
/** A newer refresh owns the loading flag. A stale run must not clear it. */
let refreshGeneration = 0;

/**
 * Fetch the next Esplora page for each address that still has its own cursor.
 * A failed address keeps its cursor so the list can be retried.
 */
export async function fetchMoreTransactions() {
  if (paging || getStoreValue().isLoading) return;
  const generation = refreshGeneration;
  const { addresses, network, txCursors } = getStoreValue();
  const open = addresses.filter(addr => txCursors[addr.address]);
  if (!addresses.length || !open.length) {
    walletStore.update(state => ({
      ...state,
      isLoadingMoreTransactions: false,
      hasMoreTransactions: false,
    }));
    return;
  }

  if (!(await prepareWalletLookups(network))) return;
  if (generation !== refreshGeneration) return;
  paging = true;
  walletStore.update(state => ({ ...state, isLoadingMoreTransactions: true }));
  const allAddressStrings = new Set(addresses.map(a => a.address));

  try {
    const fresh: Transaction[] = [];
    const seen = new Set<string>();
    const advanced: TxCursorMap = {};
    let failed = 0;
    for (const addr of open) {
      checkLookupNetwork(network);
      const cursor = txCursors[addr.address];
      if (!cursor) continue;
      try {
        const page = await blockchain.getTransactions(addr.address, cursor);
        advanced[addr.address] = cursorAfterPage(page);
        for (const rawTx of page) {
          if (seen.has(rawTx.txid)) continue;
          seen.add(rawTx.txid);
          fresh.push(mapRawTxMultiAddress(rawTx, allAddressStrings));
        }
      } catch (error) {
        failed += 1;
        console.error('[Wallet] Fetch more transactions error:', error);
      }
    }

    checkLookupNetwork(network);
    if (failed === open.length) {
      walletStore.update(state => ({ ...state, isLoadingMoreTransactions: false }));
      return;
    }

    let saved: WalletState | null = null;
    walletStore.update(state => {
      if (generation !== refreshGeneration) {
        return { ...state, isLoadingMoreTransactions: false };
      }
      if (state.network !== network) return { ...state, isLoadingMoreTransactions: false };
      const txCursorsNext: TxCursorMap = { ...state.txCursors };
      for (const [address, cursor] of Object.entries(advanced)) {
        if (state.txCursors[address] === txCursors[address]) txCursorsNext[address] = cursor;
      }
      const transactions = mergeTransactions(state.transactions, fresh);
      const capped =
        transactions.length >= TX_HISTORY_CAP && transactions.length <= state.transactions.length;
      const nextCursors = capped
        ? Object.fromEntries(addresses.map(addr => [addr.address, null]))
        : txCursorsNext;
      const next = {
        ...state,
        transactions,
        txCursors: nextCursors,
        lastTxUpdate: Date.now(),
        hasMoreTransactions: !capped && hasOpenCursor(nextCursors),
        isLoadingMoreTransactions: false,
      };
      saved = next;
      return next;
    });
    if (saved && generation === refreshGeneration) await persistTxHistory(saved);
  } catch (error) {
    console.error('[Wallet] Fetch more transactions error:', error);
    if (generation !== refreshGeneration) {
      walletStore.update(state => ({ ...state, isLoadingMoreTransactions: false }));
      return;
    }
    walletStore.update(state => ({
      ...state,
      isLoadingMoreTransactions: false,
    }));
  } finally {
    paging = false;
  }
}
