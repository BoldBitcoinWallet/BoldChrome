<script lang="ts">
  import { themeName } from '$lib/styles/theme';
  import { addressTypeUISelection, walletStore, type AddressTypeOption } from '$lib/stores/wallet';
  import { keyshareFingerprint } from '$lib/services/keyshareFingerprint';

  export let addressType: AddressTypeOption;
  export let providerLabel: string;
  export let onToggleTheme: () => void;
  export let onProviders: () => void;
  export let onSelectAddressType: (type: AddressTypeOption) => Promise<void>;
  export let onImportDescriptor: () => void;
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
  let error = '';
  let versionTaps = 0;
  let versionTapTimer: ReturnType<typeof setTimeout> | null = null;
  let switching = false;

  async function copy() {
    try {
      await navigator.clipboard.writeText(fingerprint);
      copyStatus = 'Copied';
    } catch {
      copyStatus = 'Copy failed';
    }
  }
  async function select(id: AddressTypeOption) {
    error = '';
    try {
      await onSelectAddressType(id);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not change address format.';
    }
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
      error = '';
      try {
        await onDevDebugChange(true);
      } catch (e) {
        error = e instanceof Error ? e.message : 'Could not enable developer mode.';
      }
    }
  }
  async function switchNetwork(nextTestnet: boolean) {
    if (switching || refreshing || nextTestnet === testnet) return;
    switching = true;
    error = '';
    try {
      await onSwitchNetwork(nextTestnet);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not switch network.';
    } finally {
      switching = false;
    }
  }
  async function disableDevMode() {
    error = '';
    try {
      await onDevDebugChange(false);
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not disable developer mode.';
    }
  }
</script>

<div class="wallet-settings-sheet panel-stack">
  <section>
    <h3 class="eyebrow">Wallet · {testnet ? 'Testnet4' : 'Mainnet'}</h3>
    <div class="group">
      <div class="row">
        <span>Fingerprint <code>{fingerprint}</code></span>
        <button class="copy" on:click={copy} disabled={fingerprint === 'N/A'} aria-live="polite">
          {copyStatus}
        </button>
      </div>
      <button class="row" on:click={onProviders}>
        <span>Network providers<small>{providerLabel}</small></span>
        <span aria-hidden="true">›</span>
      </button>
      <button
        class="row"
        role="switch"
        aria-checked={$themeName === 'darkPolished'}
        on:click={onToggleTheme}
      >
        Dark theme <span class="switch" aria-hidden="true"></span>
      </button>
    </div>
  </section>
  <section>
    <h3 class="eyebrow">Address format</h3>
    <div class="group">
      {#each formats as format (format.id)}
        {@const supported = !!$walletStore.chainCode || !!$walletStore.accountXpubs?.[format.id]}
        <button
          class="row"
          aria-pressed={addressType === format.id}
          disabled={!supported || refreshing || !!$addressTypeUISelection}
          on:click={() => select(format.id)}
        >
          <span>{format.name} <code>{format.prefix[testnet ? 1 : 0]}…</code></span>
          {#if addressType === format.id}<span aria-hidden="true">✓</span>{/if}
        </button>
      {/each}
    </div>
    {#if $addressTypeUISelection}<p class="hint" role="status">Updating addresses…</p>{/if}
    {#if error}<p class="field-error" role="alert">{error}</p>{/if}
  </section>
  <section>
    <h3 class="eyebrow">Advanced</h3>
    <div class="group">
      <button class="row" on:click={onImportDescriptor} disabled={refreshing}>
        Import output descriptor <span aria-hidden="true">›</span>
      </button>
      <button class="row danger" on:click={onUnpair}>Unpair wallet</button>
    </div>
  </section>
  <section>
    <h3 class="eyebrow">About</h3>
    <div class="group">
      <button class="row" on:click={tapVersion} aria-label="Extension version {version}">
        Version <code>{version}</code>
      </button>
    </div>
    {#if !devDebugEnabled && versionTaps >= 2}
      <p class="hint" role="status">
        {7 - versionTaps} more tap{7 - versionTaps === 1 ? '' : 's'} to enable developer mode
      </p>
    {/if}
  </section>
  {#if devDebugEnabled}
    <section>
      <h3 class="eyebrow">Developer Mode</h3>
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
    </section>
  {/if}
</div>

<style>
  .wallet-settings-sheet {
    gap: 22px;
  }
  h3 {
    margin-bottom: 8px;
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
  .row[aria-pressed='true'],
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
