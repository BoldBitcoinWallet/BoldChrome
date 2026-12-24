/**
 * Provider store, health ranking, and chain-scoped failover helpers.
 * Run: npx tsx scripts/test-mempool-providers.ts
 */
import { deepStrictEqual, rejects } from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  activeProviderUrls,
  ensureAtLeastOneEnabled,
  ensureMempoolProvidersSeeded,
  exclusiveEnable,
  hasChosenMempoolProviders,
  headerProviderDisplayFromEntries,
  loadDefaultMempoolProviderEntries,
  loadMempoolProviderEntries,
  parseStoredProviderEntries,
  primaryProviderUrl,
  providerUrlMatchesNetwork,
  saveMempoolProviderEntries,
} from '../src/lib/services/mempoolProvidersStore.ts';
import {
  getHostQuality,
  rankedHosts,
  recordMempoolAttempt,
  resetMempoolHealthForTests,
  scoreHost,
} from '../src/lib/services/mempoolHealth.ts';
import { hostIsTestnetApi } from '../src/lib/services/mempoolApiBase.ts';
import { mempoolClient } from '../src/lib/services/mempoolClient.ts';
import { blockchain } from '../src/lib/services/blockchain.ts';
import { GAP_LIMIT } from '../src/lib/services/hdwallet.ts';
import { initializeApp } from '../src/lib/initialization.ts';
import {
  fetchMoreTransactions,
  refreshWalletData,
  runHdDiscovery,
  updateWalletFromPairing,
  walletStore,
} from '../src/lib/stores/wallet.ts';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const defaults = loadDefaultMempoolProviderEntries('mainnet');
assert(defaults.length >= 3, 'expected curated mainnet defaults');
assert(
  defaults.every(e => e.enabled),
  'curated defaults should start enabled',
);
assert(
  providerUrlMatchesNetwork('https://mempool.space/api', 'mainnet'),
  'mainnet URL should match mainnet',
);
assert(
  !providerUrlMatchesNetwork('https://mempool.space/testnet4/api', 'mainnet'),
  'testnet URL should not match mainnet',
);
assert(
  providerUrlMatchesNetwork('https://mempool.space/testnet4/api', 'testnet'),
  'testnet4 URL should match testnet',
);

const custom = exclusiveEnable('https://mempool.example/api', defaults);
assert(primaryProviderUrl(custom) === 'https://mempool.example/api', 'exclusive primary');
assert(
  activeProviderUrls(custom).length === 1,
  'exclusive enable should leave one host on',
);

const parsed = parseStoredProviderEntries(
  JSON.stringify([
    { url: 'https://mempool.space', enabled: true },
    { url: 'https://mempool.space/api', enabled: false },
  ]),
);
assert(parsed?.length === 1, 'duplicate roots should collapse');

const forced = ensureAtLeastOneEnabled(
  defaults.map(e => ({ ...e, enabled: false })),
);
assert(forced[0].enabled, 'at least one host must stay on');

const display = headerProviderDisplayFromEntries(defaults, defaults[0].url);
assert(display.extraCount === defaults.length - 1, 'header +N should count extras');
assert(display.label.includes('+'), 'header label should include +N');

resetMempoolHealthForTests();
recordMempoolAttempt({
  ok: true,
  timeout: false,
  status: 200,
  durationMs: 200,
  at: Date.now(),
  host: 'https://fast.example',
});
recordMempoolAttempt({
  ok: false,
  timeout: true,
  status: 0,
  durationMs: 5000,
  at: Date.now(),
  host: 'https://slow.example',
});
assert(scoreHost('https://fast.example') > scoreHost('https://slow.example'), 'healthy host ranks higher');
assert(
  rankedHosts(['https://slow.example', 'https://fast.example'])[0] ===
    'https://fast.example',
  'rankedHosts should put the healthy host first',
);

assert(!hostIsTestnetApi('https://mempool.space/api'), 'mainnet is not testnet');
assert(
  hostIsTestnetApi('https://mempool.space/testnet4/api'),
  'testnet4 path is testnet',
);

mempoolClient.setPublicBases([
  'https://mempool.space/api',
  'https://mempool.space/testnet4/api',
  'https://custom.example/api',
]);
const enabled = mempoolClient.getEnabledHosts();
assert(
  enabled.includes('https://mempool.space') &&
    enabled.includes('https://mempool.space/testnet4') &&
    enabled.includes('https://custom.example'),
  'setPublicBases should keep chain path and drop /api',
);

// Use the real storage adapter and client. No fixture request may leave this process.
const stored: Record<string, unknown> = { mempoolProvidersChosen: true };
Object.assign(globalThis, {
  chrome: { storage: { local: {
    get(_keys: string[], done: (items: typeof stored) => void) { done(stored); },
    set(items: typeof stored, done: () => void) { Object.assign(stored, items); done(); },
    remove(keys: string[], done: () => void) {
      for (const key of keys) delete stored[key];
      done();
    },
  } } },
});
const requests: string[] = [];
globalThis.fetch = async input => {
  const url = String(input);
  requests.push(url);
  if (url.startsWith('https://down.example/')) return new Response('', { status: 503 });
  if (url.endsWith('/v1/prices')) return Response.json({ USD: 100000 });
  if (/\/(?:txs|utxo)$/.test(url)) return Response.json([]);
  const stats = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
  return Response.json({ chain_stats: stats, mempool_stats: stats });
};

for (const network of ['mainnet', 'testnet4'] as const) {
  blockchain.setNetwork(network);
  assert(!(await hasChosenMempoolProviders(network)), 'global flag cannot select a chain');
  deepStrictEqual(await ensureMempoolProvidersSeeded(network), []);
  deepStrictEqual(await blockchain.loadAndApplyProviders(network), []);
  deepStrictEqual(mempoolClient.getEnabledHosts(), []);
  await rejects(blockchain.getAddressStats('unselected'), /Choose lookup servers/);
  if (network === 'mainnet') {
    await rejects(blockchain.getBitcoinPrices(), /Choose lookup servers/);
  } else {
    deepStrictEqual(await blockchain.getBitcoinPrices(), { USD: 100000 });
    assert(
      requests.length > 0 && requests.every(url => url.includes('/api/v1/prices') && !url.includes('/testnet4/')),
      'testnet quotes must come from mainnet prices',
    );
    requests.length = 0;
  }
  await rejects(blockchain.getTransactionHex('unselected'), /Choose lookup servers/);
  await rejects(blockchain.broadcastTransaction('unselected'), /Choose lookup servers/);
}
deepStrictEqual(Object.keys(stored), ['mempoolProvidersChosen'], 'reading defaults must not select them');

const testnet = { url: 'https://testnet4.example/api', enabled: true };
const disabled = { url: 'https://disabled.example/api', enabled: false };
blockchain.setNetwork('mainnet');
for (const entries of [[], [disabled], [testnet], [{ url: 'https://', enabled: true }]]) {
  await rejects(saveMempoolProviderEntries(entries), /Enable at least one/);
  blockchain.setProviderEntries(entries, 'mainnet');
  assert(!blockchain.hasProvidersFor('mainnet'), 'invalid selections cannot activate defaults');
  deepStrictEqual(mempoolClient.getEnabledHosts(), []);
}
assert(!stored.mempoolProvidersMainnet, 'invalid saves must not write a list');

stored.mempoolMainnetUrl = 'https://private.example';
assert(await hasChosenMempoolProviders(), 'legacy mainnet URL should count');
assert(!(await hasChosenMempoolProviders('testnet')), 'legacy choice is mainnet only');
deepStrictEqual(await ensureMempoolProvidersSeeded(), ['https://private.example/api']);
assert(!!stored.mempoolProvidersMainnet, 'legacy URL should migrate on load');
stored.mempoolMainnetUrl = '';
for (const raw of [
  'invalid JSON', '[]', JSON.stringify([disabled]), JSON.stringify([testnet]),
  '[{"url":"https://invalid host","enabled":true}]',
  '[{"url":"https://private.example","enabled":"false"}]',
]) {
  stored.mempoolProvidersMainnet = raw;
  assert(!(await hasChosenMempoolProviders()), 'bad list must not revive a legacy choice');
  deepStrictEqual(await loadMempoolProviderEntries(), []);
}
delete stored.mempoolProvidersMainnet;
deepStrictEqual(await loadMempoolProviderEntries(), defaults, 'legacy explicit default');
delete stored.mempoolProvidersMainnet;
stored.mempoolMainnetUrl = 'https://mempool.space/testnet4/api';
assert(!(await hasChosenMempoolProviders()), 'wrong-chain legacy URL must not select defaults');
delete stored.mempoolMainnetUrl;

// A saved mainnet list must neither start discovery on bind nor authorize testnet.
await saveMempoolProviderEntries(custom);
const pairing = {
  publicKey: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  chainCode: 'ab'.repeat(32),
};
await updateWalletFromPairing(pairing);
assert(get(walletStore).addresses.length === 3, 'bind should still derive addresses locally');
assert((await initializeApp()).success, 'startup with a saved list');
assert(!stored.hdState, 'bind must defer discovery until requested');
deepStrictEqual(mempoolClient.getEnabledHosts(), ['https://mempool.example']);
await updateWalletFromPairing({ ...pairing, network: 'testnet' });
assert(get(walletStore).address.startsWith('tb1'), 'local testnet derivation');
assert((await initializeApp()).success, 'startup without a testnet choice');
assert(!(await runHdDiscovery(true)), 'forced discovery still requires a saved choice');
await refreshWalletData();
walletStore.update(state => ({
  ...state,
  transactions: [{
    txid: 'fixture', timestamp: 0, amount: 0, fee: 0, status: 'pending',
    type: 'receive', address: state.address,
  }],
}));
await fetchMoreTransactions();
deepStrictEqual(mempoolClient.getEnabledHosts(), []);
deepStrictEqual(requests.slice(), [], 'no network before provider selection');
assert(!stored.mempoolProvidersTestnet && !stored.hdState, 'no implicit testnet selection or scan');

await saveMempoolProviderEntries([testnet], 'testnet4');
assert(await hasChosenMempoolProviders('testnet'), 'testnet aliases must share a list');
stored.network = 'mainnet';
await refreshWalletData();
deepStrictEqual(requests.slice(), [], 'skip stale addresses when the bound network changed');
stored.network = 'testnet';
blockchain.setNetwork('mainnet');
assert(await runHdDiscovery(), 'saved testnet provider should unlock discovery');
assert(get(walletStore).hdState?.discoveryDone, 'scan should finish');
assert(get(walletStore).lastBalanceUpdate > 0, 'discovery should refresh');
assert(requests.length === GAP_LIMIT * 2 + 3, 'one gap scan and one refresh with cached stats');
assert(
  requests.every(
    url => url.startsWith(`${testnet.url}/`) || /\/api\/v1\/prices$/.test(url),
  ),
  'testnet lookups stay on the saved host; quotes use mainnet prices',
);
assert(
  requests.some(url => /\/api\/v1\/prices$/.test(url) && !url.includes('/testnet4/')),
  'testnet refresh must quote mainnet prices',
);
assert(!(await runHdDiscovery()), 'fresh scan should be skipped');

// An incomplete refresh must not replace the last usable snapshot.
const previous = get(walletStore);
const getUTXOs = blockchain.getUTXOs;
try {
  blockchain.getUTXOs = async () => { throw new Error('Fixture server unavailable'); };
  await refreshWalletData();
  const failed = get(walletStore);
  assert(!!failed.error && !failed.isLoading, 'show a retryable error after a partial lookup');
  assert(failed.lastBalanceUpdate === previous.lastBalanceUpdate, 'do not mark a partial balance fresh');
  assert(failed.utxos === previous.utxos, 'retain the last complete input list');
} finally {
  blockchain.getUTXOs = getUTXOs;
}
await refreshWalletData();
assert(!get(walletStore).error, 'a successful retry should clear the error');

// Force an HTTP failure, then check actual failover URLs, not just the pool contents.
requests.length = 0;
resetMempoolHealthForTests();
await saveMempoolProviderEntries([
  { url: 'https://down.example/api', enabled: true },
  disabled,
  { url: 'https://up.example/api', enabled: true },
  testnet,
]);
blockchain.setNetwork('mainnet');
await blockchain.loadAndApplyProviders();
await blockchain.getAddressStats('fixture');
deepStrictEqual(requests, [
  'https://down.example/api/address/fixture',
  'https://up.example/api/address/fixture',
]);
assert(getHostQuality('https://down.example') === 'bad', 'failed request marks primary unhealthy');
assert(getHostQuality('https://up.example') === 'fine', 'successful request marks backup healthy');
await saveMempoolProviderEntries([{ url: 'https://down.example/api', enabled: true }]);
await blockchain.loadAndApplyProviders();
deepStrictEqual(await blockchain.getBitcoinPrices(), {});
deepStrictEqual(requests.slice(2), ['https://down.example/api/v1/prices'], 'no public price fallback');
delete stored.mempoolProvidersMainnet;
assert(!(await hasChosenMempoolProviders()), 'testnet choice must not authorize mainnet');
await blockchain.loadAndApplyProviders();
deepStrictEqual(mempoolClient.getEnabledHosts(), [], 'missing list clears the old pool');
await rejects(blockchain.getAddressStats('fixture'), /Choose lookup servers/);

console.log('Mempool provider checks passed');
