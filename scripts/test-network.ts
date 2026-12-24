/** Offline Mainnet/Testnet4 switch and price-url checks. */
import { deepStrictEqual } from 'node:assert/strict';
import { get } from 'svelte/store';
import { createHash } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import {
  fiatRatesFromPrices,
  mainnetPricesUrl,
} from '../src/lib/services/mempoolApiBase.ts';
import { blockchain } from '../src/lib/services/blockchain.ts';
import { saveMempoolProviderEntries } from '../src/lib/services/mempoolProvidersStore.ts';
import { bip32 } from '../src/lib/services/hdwallet.ts';
import {
  descriptorChecksum,
  masterFingerprintFromPubKey,
} from '../src/lib/services/outputDescriptor.ts';
import {
  importOutputDescriptors,
  switchNetwork,
  updateWalletFromPairing,
  walletStore,
} from '../src/lib/stores/wallet.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  mainnetPricesUrl('https://mempool.space/testnet4/api') ===
    'https://mempool.space/api/v1/prices',
  'testnet4 API base rewrites onto mainnet prices',
);
assert(
  mainnetPricesUrl('https://mempool.space/api') === 'https://mempool.space/api/v1/prices',
  'mainnet API base stays on the same host',
);
assert(
  !mainnetPricesUrl('https://mempool.space/testnet4/api').includes('spaceapi'),
  'rewrite must not glue the host to api',
);
deepStrictEqual(
  fiatRatesFromPrices({ time: 1, USD: 80448, EUR: 71784, JPY: -1 }),
  { USD: 80448, EUR: 71784 },
  'non-positive testnet-style rates are dropped',
);

const stored: Record<string, unknown> = {};
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        get(_keys: string[], done: (items: typeof stored) => void) {
          done(stored);
        },
        set(items: typeof stored, done: () => void) {
          Object.assign(stored, items);
          done();
        },
        remove(keys: string[], done: () => void) {
          for (const key of keys) delete stored[key];
          done();
        },
      },
    },
  },
});
const requests: string[] = [];
globalThis.fetch = async input => {
  const url = String(input);
  requests.push(url);
  if (url.endsWith('/v1/prices')) return Response.json({ USD: 100000, time: 1 });
  if (/\/(?:txs|utxo)$/.test(url)) return Response.json([]);
  const stats = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
  return Response.json({ chain_stats: stats, mempool_stats: stats });
};

await saveMempoolProviderEntries([{ url: 'https://mempool.example/api', enabled: true }], 'mainnet');
await saveMempoolProviderEntries(
  [{ url: 'https://testnet4.example/api', enabled: true }],
  'testnet4',
);

const pairing = {
  publicKey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  chainCode: 'ab'.repeat(32),
};
await updateWalletFromPairing(pairing);
assert(get(walletStore).address.startsWith('bc1'), 'legacy bind starts on mainnet');
assert((await switchNetwork('testnet')) === 'ready', 'chaincode can watch testnet');
assert(get(walletStore).network === 'testnet', 'switch stores testnet');
assert(get(walletStore).address.startsWith('tb1'), 'chaincode switch derives testnet addresses');
assert((await switchNetwork('mainnet')) === 'ready', 'saved mainnet providers unlock the switch back');
assert(get(walletStore).address.startsWith('bc1'), 'switching back restores mainnet addresses');

blockchain.setNetwork('testnet');
blockchain.setProviderEntries(
  [{ url: 'https://testnet4.example/api', enabled: true }],
  'testnet',
);
requests.length = 0;
deepStrictEqual(await blockchain.getBitcoinPrices(), { USD: 100000 });
assert(
  requests.every(url => url.includes('/api/v1/prices') && !url.includes('testnet4')),
  'testnet price fetch must not call the testnet4 prices route',
);

const digest = (s: string) => createHash('sha256').update(s).digest();
const root = bip32.fromSeed(digest('offline Bold network fixture'));
const publicKey = Buffer.from(root.publicKey).toString('hex');
const fingerprint = masterFingerprintFromPubKey(publicKey);
function descriptor(coin: 0 | 1) {
  const chainRoot =
    coin === 1 ? bip32.fromSeed(digest('offline Bold network fixture'), bitcoin.networks.testnet) : root;
  const account = chainRoot.derive(84).derive(coin).derive(0).neutered();
  const xpub = account.toBase58();
  const body = `wpkh([${fingerprint}/84'/${coin}'/0']${xpub}/0/*)`;
  return `${body}#${descriptorChecksum(body)}`;
}

await updateWalletFromPairing({ publicKey, network: 'mainnet' });
await importOutputDescriptors([descriptor(0)]);
assert(get(walletStore).accountXpubs?.['segwit-native']?.startsWith('xpub'), 'bind stores mainnet xpub');
assert((await switchNetwork('testnet')) === 'need-descriptors', 'Spec v2 needs testnet descriptors');
assert(!get(walletStore).accountXpubs, 'mainnet xpubs must not be reused on testnet');
await importOutputDescriptors([descriptor(1)]);
assert(get(walletStore).address.startsWith('tb1'), 'imported testnet descriptor derives tb1');
assert((await switchNetwork('mainnet')) === 'ready', 'stored mainnet xpubs restore the original chain');
assert(get(walletStore).address.startsWith('bc1'), 'switching back derives the mainnet address again');

await updateWalletFromPairing({ publicKey, network: 'mainnet' });
await importOutputDescriptors([descriptor(0), descriptor(1)], [descriptor(0)]);
assert(get(walletStore).network === 'mainnet', 'bind stays on the phone network');
assert(get(walletStore).accountXpubs?.['segwit-native']?.startsWith('xpub'), 'active set is mainnet');
assert((await switchNetwork('testnet')) === 'ready', 'one bind stores both networks');
assert(get(walletStore).address.startsWith('tb1'), 'stored testnet descriptor derives tb1');
assert((await switchNetwork('mainnet')) === 'ready', 'stored mainnet descriptor is still there');

console.log('Network switch fixtures passed.');
