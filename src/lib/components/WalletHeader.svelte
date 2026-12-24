<script lang="ts">
  import { onMount, tick } from 'svelte';
  import bitcoin from '$lib/assets/bitcoin-logo.png';
  import { getHostQuality, subscribeMempoolHealth } from '$lib/services/mempoolHealth';
  import { normalizeMempoolApiRoot } from '$lib/services/mempoolApiBase';
  import { mempoolClient } from '$lib/services/mempoolClient';
  import type { HeaderProviderDisplay } from '$lib/services/mempoolProvidersStore';
  import { walletStore } from '$lib/stores/wallet';
  import NetworkActivityBar from '$lib/components/NetworkActivityBar.svelte';

  export let provider: HeaderProviderDisplay;
  export let primary: string;
  export let network: 'mainnet' | 'testnet';
  export let currency: string;
  export let rate: number;
  export let refreshing: boolean;
  export let onProviders: () => void;
  export let onRefresh: () => void;
  export let onCurrency: () => void;
  export let onSettings: () => void;

  let menu: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let open = false;
  // Side panel pages have no current tab; a full-tab page does.
  let inFullTab = false;
  let health = getHostQuality(normalizeMempoolApiRoot(primary));
  let inflight = 0;
  $: health = getHostQuality(normalizeMempoolApiRoot(primary));
  $: busy =
    refreshing ||
    inflight > 0 ||
    $walletStore.isLoading ||
    $walletStore.isLoadingMoreTransactions;
  $: price = rate
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(
        rate,
      )
    : currency;
  onMount(() => {
    try {
      globalThis.chrome?.tabs?.getCurrent?.((tab) => {
        inFullTab = !!tab?.id;
      });
    } catch {
      inFullTab = false;
    }
    const stopHealth = subscribeMempoolHealth(
      () => (health = getHostQuality(normalizeMempoolApiRoot(primary))),
    );
    const stopActivity = mempoolClient.subscribeActivity((count) => (inflight = count));
    return () => {
      stopHealth();
      stopActivity();
    };
  });

  function close() {
    open = false;
    trigger?.focus();
  }
  function focusItem(delta: number) {
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])];
    const index = items.findIndex((item) => item === document.activeElement);
    items[(index + delta + items.length) % items.length]?.focus();
  }
  async function toggle() {
    if (open) return close();
    open = true;
    await tick();
    focusItem(1);
  }
  function navigate(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusItem(e.key === 'ArrowDown' ? 1 : -1);
    }
  }
  function outside(e: Event) {
    if (open && e.target instanceof Node && !menu.contains(e.target)) open = false;
  }
  function expand() {
    close();
    const url = chrome.runtime.getURL('popup.html');
    chrome.tabs.query({ url }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.id) chrome.tabs.create({ url });
      else {
        chrome.tabs.update(tab.id, { active: true });
        chrome.windows.update(tab.windowId, { focused: true });
      }
    });
  }
</script>

<svelte:window on:pointerdown={outside} on:focusin={outside} on:keydown={navigate} />
<header>
  <button
    class="price"
    class:breathing={busy}
    aria-busy={busy}
    on:click={onCurrency}
    aria-label="Bitcoin price {price}, change currency"
  >
    <img src={bitcoin} width="18" height="18" alt="Bitcoin" />{price}
    <svg
      class="chevron"
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg
    >
  </button>
  <button
    class="provider"
    on:click={onProviders}
    aria-label="Network providers: {provider.label}, {busy
      ? 'network activity'
      : (health ?? 'not checked')}"
    title={provider.label}
  >
    <span class="dot {health ?? ''}" class:busy></span>
    <span class="host">{provider.host}</span>
    {#if provider.extraCount}<span>+{provider.extraCount}</span>{/if}
  </button>
  <div class="refresh-slot">
    {#if !refreshing}
      <button
        class="icon-btn header-btn"
        aria-label="Refresh wallet"
        title="Refresh"
        on:click={onRefresh}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
        </svg>
      </button>
    {/if}
  </div>
  <button class="icon-btn header-btn" aria-label="Settings" title="Settings" on:click={onSettings}>
    <svg
      viewBox="0 0 24 24"
      width="21"
      height="21"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"
      />
    </svg>
  </button>
  {#if !inFullTab}
  <div class="more" bind:this={menu}>
    <button
      class="icon-btn header-btn"
      bind:this={trigger}
      aria-label="More wallet actions"
      aria-haspopup="menu"
      aria-expanded={open}
      on:click={toggle}
    >
      <svg width="22" height="22" fill="currentColor" aria-hidden="true">
        <circle cx="4" cy="11" r="1.8" /><circle cx="11" cy="11" r="1.8" /><circle
          cx="18"
          cy="11"
          r="1.8"
        />
      </svg>
    </button>
    {#if open}
      <div role="menu" aria-label="Wallet actions">
        <button role="menuitem" on:click={expand}>
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M15 3h6v6M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
          </svg>
          Open in full tab
        </button>
      </div>
    {/if}
  </div>
  {/if}
  {#if network === 'testnet'}<strong>Testnet4 · Test bitcoin only</strong>{/if}
  <NetworkActivityBar {refreshing} />
</header>

<style>
  header {
    position: relative;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto auto;
    align-items: center;
    gap: 4px;
    padding: 12px 10px 12px 16px;
    border-bottom: 1px solid var(--line);
  }
  .header-btn {
    width: 40px;
    height: 40px;
    min-height: 40px;
  }
  .refresh-slot {
    width: 40px;
    height: 40px;
  }
  .chevron {
    color: var(--muted);
    margin-left: -2px;
  }
  @media (max-width: 340px) {
    .host {
      display: none;
    }
  }
  .price,
  .provider {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .price {
    font-size: 13px;
    font-weight: 650;
    min-height: 36px;
    letter-spacing: -0.03em;
  }
  .provider {
    justify-self: center;
    max-width: 100%;
    padding: 7px 10px;
    font-size: 12px;
    font-weight: 550;
    border: 1px solid var(--line);
    border-radius: 20px;
    background: var(--color-cardBackground);
  }
  .host {
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--muted);
  }
  .dot.busy {
    animation: network-activity 0.9s ease-in-out infinite;
  }
  @keyframes network-activity {
    0%,
    100% {
      transform: scale(1);
      opacity: 1;
    }
    50% {
      transform: scale(1.7);
      opacity: 0.4;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot.busy {
      animation: none;
    }
  }
  .fine {
    background: var(--positive);
  }
  .slow {
    background: var(--caution);
  }
  .bad {
    background: var(--negative);
  }
  .more {
    position: relative;
  }
  [role='menu'] {
    position: absolute;
    z-index: 2;
    right: 0;
    top: calc(100% + 4px);
    width: 176px;
    padding: 5px;
    background: var(--color-background);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 8px 28px #0002;
  }
  [role='menuitem'] {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px;
    text-align: left;
    width: 100%;
    font-size: 13px;
  }
  [role='menuitem']:hover {
    background: var(--color-cardBackground);
  }
  .provider:hover,
  .price:hover {
    color: var(--accent);
  }
  strong {
    grid-column: 1/-1;
    font-size: 12px;
    text-align: center;
    color: var(--caution);
  }
</style>
