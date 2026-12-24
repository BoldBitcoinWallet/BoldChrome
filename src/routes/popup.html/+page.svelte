<script lang="ts">
  import { onMount } from 'svelte';
  import { storage } from '$lib/services/storage';
  import { blockchain } from '$lib/services/blockchain';
  import { qr } from '$lib/services/qr';
  import { applyTheme, themeName } from '$lib/styles/theme';
  import {
    walletStore,
    initializeWalletStore,
    resetWallet,
    refreshWalletData,
    runHdDiscovery,
    getCurrentReceiveAddress,
    hasWatchOnlyHdMaterial,
    importOutputDescriptor,
    switchAddressType,
    switchNetwork,
    isDevDebugEnabled,
    setDevDebugEnabled,
    type AddressTypeOption,
    type NetworkSwitchResult,
  } from '$lib/stores/wallet';
  import {
    fallbackProviderUrl,
    headerProviderDisplayFromEntries,
    primaryProviderUrl,
    loadMempoolProviderEntries,
    saveMempoolProviderEntries,
    type MempoolProviderEntry,
  } from '$lib/services/mempoolProvidersStore';
  import BindWallet from '$lib/components/BindWallet.svelte';
  import PinScreen from '$lib/components/PinScreen.svelte';
  import PanelDialog from '$lib/components/PanelDialog.svelte';
  import LookupServersScreen from '$lib/components/LookupServersScreen.svelte';
  import WalletSettingsSheet from '$lib/components/WalletSettingsSheet.svelte';
  import WalletHeader from '$lib/components/WalletHeader.svelte';
  import WalletHome from '$lib/components/WalletHome.svelte';
  import SendPanel from '$lib/components/SendPanel.svelte';
  import SendHandoff from '$lib/components/SendHandoff.svelte';
  import ReceivePanel from '$lib/components/ReceivePanel.svelte';
  import QRScannerPopup from '$lib/components/QRScannerPopup.svelte';
  import type { SendQrHandoff } from '$lib/services/qr';
  import { version as packageVersion } from '../../../package.json';

  const titles = {
    settings: 'Settings',
    providers: 'Network providers',
    currency: 'Display currency',
    send: 'Send Bitcoin',
    receive: 'Receive Bitcoin',
    handoff: 'Review on your phone',
    descriptor: 'Import output descriptor',
    unpair: 'Unpair wallet?',
  };
  type Screen =
    | 'loading'
    | 'bind'
    | 'unlock'
    | 'providers'
    | 'set-pin'
    | 'incomplete'
    | 'need-descriptors'
    | 'wallet'
    | 'error';
  let screen: Screen = 'loading';
  let panel: keyof typeof titles | null = null;
  let pinHash: string | null = null;
  let providerEntries: MempoolProviderEntry[] = [];
  let saving = false;
  let refreshing = false;
  let syncError = '';
  let panelError = '';
  let handoff: SendQrHandoff | null = null;
  let currency = 'USD';
  let prices: Record<string, number> = {};
  let devDebugEnabled = false;
  const version = globalThis.chrome?.runtime?.getManifest?.().version ?? packageVersion;
  let revision = 0;
  const currencies = {
    USD: 'US Dollar',
    EUR: 'Euro',
    GBP: 'British Pound',
    JPY: 'Japanese Yen',
    AUD: 'Australian Dollar',
    CAD: 'Canadian Dollar',
    CHF: 'Swiss Franc',
  };

  $: network = $walletStore.network;
  $: provider = headerProviderDisplayFromEntries(providerEntries, fallbackProviderUrl(network));
  $: rate = prices[currency] || 0;
  $: fiatSymbol =
    new Intl.NumberFormat('en-US', { style: 'currency', currency })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value ?? currency;
  $: current = $walletStore.hdState ? getCurrentReceiveAddress() : null;
  $: address = current?.address ?? $walletStore.address;
  $: addressType =
    current?.type ??
    $walletStore.addresses.find((item) => item.address === address)?.type ??
    'segwit-native';

  async function toggleTheme() {
    const dark = $themeName !== 'darkPolished';
    applyTheme(dark ? 'darkPolished' : 'lightPolished');
    await storage.set('theme', dark ? 'dark' : 'light');
  }

  function closePanel() {
    if (panel === 'handoff') qr.clearSession();
    handoff = null;
    panelError = '';
    panel = null;
  }

  function lockWallet() {
    closePanel();
    screen = 'unlock';
  }

  async function start() {
    screen = 'loading';
    if (!globalThis.chrome?.storage?.local) {
      screen = 'bind';
      return;
    }
    try {
      await initializeWalletStore();
      const stored = await storage.get<string>('currency');
      if (stored && Object.hasOwn(currencies, stored)) currency = stored;
      const cachedPrices = await storage.get<string>('fiatPrices');
      if (cachedPrices) {
        try {
          const parsed = JSON.parse(cachedPrices) as { rates?: Record<string, number> };
          if (parsed.rates && typeof parsed.rates === 'object') {
            prices = Object.fromEntries(
              Object.entries(parsed.rates).filter(
                ([, value]) => typeof value === 'number' && value > 0,
              ),
            );
          }
        } catch {
          prices = {};
        }
      }
      pinHash = await storage.get<string>('pinHash');
      devDebugEnabled = await isDevDebugEnabled();
      if (!devDebugEnabled && $walletStore.network === 'testnet' && $walletStore.publicKey) {
        await switchNetwork('mainnet');
      }
      if (!$walletStore.publicKey) screen = 'bind';
      else if (pinHash) screen = 'unlock';
      else await loadProviders();
    } catch {
      screen = 'error';
    }
  }

  async function loadProviders() {
    screen = 'loading';
    try {
      if (!hasWatchOnlyHdMaterial($walletStore)) {
        screen = $walletStore.publicKey ? 'need-descriptors' : 'incomplete';
        return;
      }
      const boundNetwork = $walletStore.network;
      providerEntries = await loadMempoolProviderEntries(boundNetwork);
      if (!providerEntries.length) {
        screen = 'providers';
        return;
      }
      activate();
    } catch {
      screen = 'error';
    }
  }

  function activate() {
    blockchain.setNetwork($walletStore.network);
    blockchain.setProviderEntries(providerEntries, $walletStore.network);
    if (!pinHash) {
      screen = 'set-pin';
      return;
    }
    screen = 'wallet';
    void sync();
  }

  async function saveProviders(entries: MempoolProviderEntry[]) {
    saving = true;
    try {
      providerEntries = await saveMempoolProviderEntries(entries, network);
      closePanel();
      activate();
    } finally {
      saving = false;
    }
  }

  async function sync() {
    if (screen !== 'wallet' || refreshing) return;
    refreshing = true;
    syncError = '';
    const run = ++revision;
    try {
      const ran = await runHdDiscovery();
      if (!ran && run === revision) await refreshWalletData();
      const latest = await blockchain.getBitcoinPrices();
      if (run === revision && Object.keys(latest).length) {
        prices = latest;
        await storage.set(
          'fiatPrices',
          JSON.stringify({ rates: latest, savedAt: Date.now() }),
        );
      }
    } catch {
      if (run === revision) syncError = 'Could not update the wallet. Check your network providers.';
    } finally {
      if (run === revision) refreshing = false;
    }
  }

  async function applyNetworkSwitch(result: NetworkSwitchResult) {
    closePanel();
    if (result === 'need-descriptors') {
      screen = 'need-descriptors';
      return;
    }
    await loadProviders();
  }

  async function changeNetwork(testnet: boolean) {
    if (refreshing || saving) return;
    refreshing = true;
    try {
      await applyNetworkSwitch(await switchNetwork(testnet ? 'testnet' : 'mainnet'));
    } finally {
      refreshing = false;
    }
  }

  async function changeDevDebug(enabled: boolean) {
    await setDevDebugEnabled(enabled);
    devDebugEnabled = enabled;
    if (!enabled && $walletStore.network === 'testnet') {
      await applyNetworkSwitch(await switchNetwork('mainnet'));
    }
  }

  async function changeType(type: AddressTypeOption) {
    if (refreshing || saving) return;
    refreshing = true;
    try {
      if (type !== addressType) await switchAddressType(type);
    } finally {
      refreshing = false;
    }
  }

  async function addDescriptor(raw: string) {
    saving = true;
    try {
      await importOutputDescriptor(raw);
      closePanel();
      await loadProviders();
    } catch (e) {
      panelError = e instanceof Error ? e.message : 'Could not import descriptor.';
    } finally {
      saving = false;
    }
  }

  async function unpair() {
    saving = true;
    try {
      await resetWallet();
      pinHash = null;
      prices = {};
      providerEntries = [];
      closePanel();
      screen = 'bind';
    } catch {
      panelError = 'Could not unpair. Try again.';
    } finally {
      saving = false;
    }
  }

  onMount(() => {
    void start();
    return () => {
      revision++;
    };
  });
</script>

<main class="popup-root">
  {#if screen === 'wallet'}
    <WalletHeader
      {provider}
      primary={primaryProviderUrl(providerEntries)}
      {network}
      {rate}
      {currency}
      {refreshing}
      onCurrency={() => (panel = 'currency')}
      onProviders={() => (panel = 'providers')}
      onSettings={() => (panel = 'settings')}
      onRefresh={sync}
    />
    <WalletHome
      {address}
      {rate}
      {currency}
      {refreshing}
      {syncError}
      onRetry={sync}
      onSend={() => (panel = 'send')}
      onReceive={() => (panel = 'receive')}
    />
    {#if !panel}
      <button class="lock-fab" aria-label="Lock wallet" title="Lock wallet" on:click={lockWallet}>
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="11" width="16" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      </button>
    {/if}
  {:else}
    <div class="setup">
      <div class="setup-body">
        {#if screen === 'loading'}
          <p role="status">Opening wallet…</p>
        {:else if screen === 'error'}
          <div class="panel-stack">
            <h1>Couldn’t load wallet</h1>
            <p class="hint">Check the extension’s storage and try again.</p>
            <button class="btn-primary" on:click={start}>Try again</button>
          </div>
        {:else if screen === 'bind'}
          <BindWallet onBound={start} />
        {:else if screen === 'providers'}
          <LookupServersScreen entries={providerEntries} {network} onSave={saveProviders} onboarding />
        {:else if screen === 'incomplete'}
          <div class="panel-stack">
            <h1>Incomplete pairing</h1>
            <p>This older pairing has no watch-only addresses. Bind again using the latest Bold app.</p>
            <button class="btn-primary" on:click={() => (panel = 'unpair')}>
              Unpair and bind again
            </button>
          </div>
        {:else if screen === 'need-descriptors'}
          <div class="panel-stack">
            <h1>
              Switch Bold on the phone to {$walletStore.network === 'testnet' ? 'Testnet4' : 'Mainnet'} and scan this wallet’s output descriptor.
            </h1>
            <button class="btn-primary" on:click={() => (panel = 'descriptor')}>
              Scan output descriptor
            </button>
            <button
              class="btn-secondary"
              on:click={() => changeNetwork($walletStore.network !== 'testnet')}
            >
              Switch back to {$walletStore.network === 'testnet' ? 'Mainnet' : 'Testnet4'}
            </button>
          </div>
        {:else}
          <PinScreen
            {pinHash}
            onVerified={async (hash) => {
              pinHash = hash;
              if (screen === 'unlock') await loadProviders();
              else activate();
            }}
          />
        {/if}
      </div>
    </div>
  {/if}

  {#if panel}
    <PanelDialog title={titles[panel]} onClose={closePanel} busy={saving} refreshing={refreshing || saving}>
      {#if panel === 'settings'}
        <WalletSettingsSheet
          {addressType}
          {refreshing}
          {devDebugEnabled}
          {version}
          providerLabel={provider.label}
          onToggleTheme={toggleTheme}
          onProviders={() => (panel = 'providers')}
          onSelectAddressType={changeType}
          onUnpair={() => (panel = 'unpair')}
          onSwitchNetwork={changeNetwork}
          onDevDebugChange={changeDevDebug}
        />
      {:else if panel === 'providers'}
        <LookupServersScreen entries={providerEntries} {network} onSave={saveProviders} {refreshing} />
      {:else if panel === 'currency'}
        {#each Object.entries(currencies) as [code, name]}
          <button
            class="currency"
            aria-pressed={currency === code}
            on:click={async () => {
              await storage.set('currency', code);
              currency = code;
              closePanel();
            }}
          >
            <strong>{code}</strong>{name}
            {#if currency === code}<span aria-hidden="true">✓</span>{/if}
          </button>
        {/each}
      {:else if panel === 'receive'}
        {#key address}
          <ReceivePanel {address} path={current?.path ?? ''} {network} />
        {/key}
      {:else if panel === 'send'}
        <SendPanel
          {fiatSymbol}
          btcRateForFiat={rate}
          onCancel={closePanel}
          onReady={(next) => {
            if (panel === 'send') {
              handoff = next;
              panel = 'handoff';
            }
          }}
        />
      {:else if panel === 'handoff' && handoff}
        <div class="panel-stack">
          <SendHandoff {handoff} />
          <button class="btn-primary" on:click={closePanel}>Done</button>
        </div>
      {:else if panel === 'descriptor'}
        <QRScannerPopup onScan={addDescriptor} onClose={closePanel} />
      {:else if panel === 'unpair'}
        <div class="panel-stack">
          <p>
            This removes the watch-only wallet and PIN from this extension. Your phone wallet is
            unchanged.
          </p>
          {#if refreshing}<p role="status" class="hint">Finishing the current sync…</p>{/if}
          <button class="btn-primary danger" disabled={saving || refreshing} on:click={unpair}>
            Unpair wallet
          </button>
          <button class="btn-secondary" disabled={saving} on:click={closePanel}>Cancel</button>
        </div>
      {/if}
      {#if panelError}<p class="field-error" role="alert">{panelError}</p>{/if}
    </PanelDialog>
  {/if}
</main>

<style>
  .popup-root {
    position: relative;
    width: min(100%, 680px);
    margin: auto;
    height: 100dvh;
    display: flex;
    flex-direction: column;
  }
  .lock-fab {
    position: absolute;
    right: 16px;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    z-index: 5;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    color: var(--action-ink);
    background: var(--action);
    box-shadow: 0 6px 20px rgb(0 0 0 / 28%);
  }
  .lock-fab:hover {
    box-shadow:
      inset 0 0 0 100px rgb(128 128 128 / 15%),
      0 6px 20px rgb(0 0 0 / 28%);
  }
  .setup {
    overflow: auto;
    display: flex;
    flex: 1;
    min-height: 0;
    padding: clamp(18px, 6vw, 36px);
  }
  .setup-body {
    width: min(100%, 390px);
    margin: auto;
    min-width: 0;
  }
  .currency {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 12px;
    width: 100%;
  }
  .currency[aria-pressed='true'],
  .currency:hover {
    color: var(--accent);
    background: var(--color-cardBackground);
  }
  .currency span {
    margin-left: auto;
  }
  .danger {
    background: #b43237;
    color: white;
  }
</style>
