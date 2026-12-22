<script lang="ts">
  import { themeName } from '$lib/styles/theme';
  import { addressTypeUISelection, walletStore, type AddressTypeOption } from '$lib/stores/wallet';
  import { keyshareFingerprint } from '$lib/services/keyshareFingerprint';

  export let addressType: AddressTypeOption;
  export let providerLabel: string;
  export let onToggleTheme: () => void;
  export let onProviders: () => void;
  export let onSelectAddressType: (type: AddressTypeOption) => Promise<void>;
  export let onUnpair: () => void;
  export let onSwitchNetwork: (testnet: boolean) => Promise<void>;
  export let onDevDebugChange: (enabled: boolean) => Promise<void>;
  export let refreshing: boolean;
  export let devDebugEnabled: boolean;
  export let version: string;

  const formats: { id: AddressTypeOption; name: string; prefix: [string, string] }[] = [
    { id: 'segwit-native', name: 'Native SegWit', prefix: ['bc1q', 'tb1q'] },
    { id: 'segwit-nested', name: 'Compatible SegWit', prefix: ['3', '2'] },
    { id: 'legacy', name: 'Legacy', prefix: ['1', 'm / n'] },
  ];
  $: fingerprint = keyshareFingerprint($walletStore.publicKey);
  $: testnet = $walletStore.network === 'testnet';
  let copyStatus = 'Copy';
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  let formatError = '';
  let networkError = '';
  let devError = '';
  let versionTaps = 0;
  let versionTapTimer: ReturnType<typeof setTimeout> | null = null;
  let switching = false;

  async function copy() {
    if (copyTimer) clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(fingerprint);
      copyStatus = 'Copied';
    } catch {
      copyStatus = 'Copy failed';
    }
    copyTimer = setTimeout(() => {
      copyStatus = 'Copy';
    }, 2000);
  }
  async function select(id: AddressTypeOption) {
    formatError = '';
    try {
      await onSelectAddressType(id);
    } catch (e) {
      formatError = e instanceof Error ? e.message : 'Could not change address format.';
    }
  }
  const tabs = [
    { id: 'general', label: 'General' },
    { id: 'wallet', label: 'Wallet' },
    { id: 'advanced', label: 'Advanced' },
  ] as const;
  type SettingsTab = (typeof tabs)[number]['id'];
  let activeTab: SettingsTab = 'general';
  function tabKeys(e: KeyboardEvent) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const index = tabs.findIndex((tab) => tab.id === activeTab);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    activeTab = tabs[next].id;
    document.getElementById(`settings-tab-${activeTab}`)?.focus();
  }
  function formatKeys(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const group = (e.currentTarget as HTMLElement).closest('[role="radiogroup"]');
    const radios = [...(group?.querySelectorAll<HTMLButtonElement>('[role="radio"]:enabled') ?? [])];
    const index = radios.findIndex((el) => el === document.activeElement);
    if (index < 0) return;
    e.preventDefault();
    const next = radios[(index + (e.key === 'ArrowDown' ? 1 : -1) + radios.length) % radios.length];
    next?.focus();
    next?.click();
  }
  async function tapVersion() {
    if (devDebugEnabled) return;
    versionTaps += 1;
    if (versionTapTimer) clearTimeout(versionTapTimer);
    versionTapTimer = setTimeout(() => {
      versionTaps = 0;
    }, 3000);
    if (versionTaps >= 7) {
      versionTaps = 0;
      devError = '';
      try {
        await onDevDebugChange(true);
      } catch (e) {
        devError = e instanceof Error ? e.message : 'Could not enable developer mode.';
      }
    }
  }
  async function switchNetwork(nextTestnet: boolean) {
    if (switching || refreshing || nextTestnet === testnet) return;
    switching = true;
    networkError = '';
    try {
      await onSwitchNetwork(nextTestnet);
    } catch (e) {
      networkError = e instanceof Error ? e.message : 'Could not switch network.';
    } finally {
      switching = false;
    }
  }
  async function disableDevMode() {
    devError = '';
    try {
      await onDevDebugChange(false);
    } catch (e) {
      devError = e instanceof Error ? e.message : 'Could not disable developer mode.';
    }
  }
</script>

<div class="wallet-settings-sheet panel-stack">
  <section aria-label="Wallet identity">
    <div class="group">
      <div class="row">
        <span>Fingerprint <code>{fingerprint}</code></span>
        <button class="copy" on:click={copy} disabled={fingerprint === 'N/A'} aria-live="polite">
          {copyStatus}
        </button>
      </div>
      <div class="row">
        <span>Network</span>
        <span class="badge" class:testnet>{testnet ? 'Testnet4' : 'Mainnet'}</span>
      </div>
      <button class="row" on:click={tapVersion} aria-label="Extension version {version}">
        Version <code>{version}</code>
      </button>
    </div>
    {#if !devDebugEnabled && versionTaps >= 2}
      <p class="hint" role="status">
        {7 - versionTaps} more tap{7 - versionTaps === 1 ? '' : 's'} to enable developer mode
      </p>
    {/if}
    {#if devError && !devDebugEnabled}<p class="field-error" role="alert">{devError}</p>{/if}
  </section>

  <div class="tabs" role="tablist" aria-label="Settings sections">
    {#each tabs as tab (tab.id)}
      <button
        id="settings-tab-{tab.id}"
        role="tab"
        aria-selected={activeTab === tab.id}
        aria-controls="settings-panel-{tab.id}"
        tabindex={activeTab === tab.id ? 0 : -1}
        on:click={() => (activeTab = tab.id)}
        on:keydown={tabKeys}
      >
        {tab.label}
      </button>
    {/each}
  </div>

  {#if activeTab === 'general'}
    <div id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general">
      <div class="group">
        <button
          class="row"
          role="switch"
          aria-checked={$themeName === 'darkPolished'}
          on:click={onToggleTheme}
        >
          Dark theme <span class="switch" aria-hidden="true"></span>
        </button>
        <button class="row" on:click={onProviders}>
          <span>Network providers<small>{providerLabel}</small></span>
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </div>
  {:else if activeTab === 'wallet'}
    <div id="settings-panel-wallet" role="tabpanel" aria-labelledby="settings-tab-wallet">
      <div class="group" role="radiogroup" aria-label="Address format">
        {#each formats as format (format.id)}
          {@const supported = !!$walletStore.chainCode || !!$walletStore.accountXpubs?.[format.id]}
          <button
            class="row"
            role="radio"
            aria-checked={addressType === format.id}
            disabled={!supported || refreshing || !!$addressTypeUISelection}
            on:click={() => select(format.id)}
            on:keydown={formatKeys}
          >
            <span>{format.name} <code>{format.prefix[testnet ? 1 : 0]}…</code></span>
            {#if addressType === format.id}<span aria-hidden="true">✓</span>{/if}
          </button>
        {/each}
      </div>
      {#if $addressTypeUISelection}<p class="hint" role="status">Updating addresses…</p>{/if}
      {#if formatError}<p class="field-error" role="alert">{formatError}</p>{/if}
    </div>
  {:else}
    <div id="settings-panel-advanced" role="tabpanel" aria-labelledby="settings-tab-advanced">
      {#if devDebugEnabled}
        <h4 class="subhead">Developer Mode</h4>
        <div class="group">
          <div class="row network-switch">
            <span>Mainnet</span>
            <button
              class="row switch-btn"
              role="switch"
              aria-checked={testnet}
              aria-label="Testnet4"
              disabled={switching || refreshing}
              on:click={() => switchNetwork(!testnet)}
            >
              <span class="switch" aria-hidden="true"></span>
            </button>
            <span>Testnet4</span>
          </div>
          <button class="row" on:click={disableDevMode}>Disable developer mode</button>
        </div>
        <p class="hint">
          Testnet4 uses test bitcoin only. Bold on the phone must be on the same network before you
          scan a send QR. Fiat quotes still use mainnet prices.
        </p>
        {#if networkError}<p class="field-error" role="alert">{networkError}</p>{/if}
        {#if devError}<p class="field-error" role="alert">{devError}</p>{/if}
      {/if}
      <h4 class="subhead">Danger zone</h4>
      <div class="group">
        <button class="row danger" on:click={onUnpair}>Unpair wallet</button>
      </div>
      <p class="hint">Removes the watch-only wallet and PIN from this extension only.</p>
    </div>
  {/if}
</div>

<style>
  .wallet-settings-sheet {
    gap: 16px;
  }
  .tabs {
    display: flex;
    gap: 4px;
    padding: 4px;
    background: var(--color-cardBackground);
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .tabs [role='tab'] {
    flex: 1;
    min-height: 36px;
    padding: 6px 8px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 550;
    color: var(--muted);
  }
  .tabs [role='tab']:hover {
    color: var(--color-text);
  }
  .tabs [role='tab'][aria-selected='true'] {
    background: var(--color-background);
    color: var(--color-text);
    font-weight: 650;
    box-shadow: 0 1px 4px rgb(0 0 0 / 12%);
  }
  [role='tabpanel'] > .hint,
  [role='tabpanel'] > .field-error {
    margin-top: 8px;
  }
  .subhead {
    margin: 12px 0 8px;
    font-size: 12px;
    font-weight: 650;
    color: var(--muted);
  }
  .badge {
    padding: 2px 8px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font-size: 12px;
    font-weight: 650;
  }
  .badge.testnet {
    background: color-mix(in srgb, var(--caution) 16%, transparent);
    color: var(--caution);
  }
  .group {
    background: var(--color-cardBackground);
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .row {
    width: 100%;
    min-height: 48px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    text-align: left;
    font-size: 13px;
    font-weight: 550;
  }
  .row + .row {
    border-top: 1px solid var(--line);
    border-radius: 0;
  }
  button.row:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
  .row > span {
    min-width: 0;
  }
  .row[role='radio'][aria-checked='true'],
  .copy {
    color: var(--accent);
    font-weight: 650;
  }
  code,
  small {
    color: var(--muted);
    font: 12px var(--font-mono);
  }
  code {
    margin-left: 4px;
  }
  small {
    display: block;
    margin-top: 4px;
    overflow-wrap: anywhere;
  }
  .switch {
    background: var(--muted);
    padding: 3px;
    width: 36px;
    border-radius: 18px;
  }
  .switch::after {
    content: '';
    display: block;
    background: white;
    width: 16px;
    height: 16px;
    border-radius: 50%;
  }
  [aria-checked='true'] .switch {
    background: var(--accent);
  }
  [aria-checked='true'] .switch::after {
    transform: translateX(14px);
    background: var(--color-background);
  }
  .network-switch {
    justify-content: center;
    gap: 12px;
  }
  .switch-btn {
    width: auto;
    min-height: 48px;
    padding: 0;
    border: 0;
    background: transparent;
  }
  .danger {
    color: var(--negative);
  }
</style>
