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
  export let onLock: () => void;

  let menu: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let open = false;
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
    trigger.focus();
  }
  function focusItem(delta: number) {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')];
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
  <button class="price" on:click={onCurrency} aria-label="Bitcoin price {price}, change currency">
    <img src={bitcoin} width="18" height="18" alt="Bitcoin" />{price}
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
  <button class="icon-btn" aria-label="Settings" title="Settings" on:click={onSettings}>
    <svg
      viewBox="0 0 24 24"
      width="21"
      height="21"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M3 6h5m4 0h9M3 12h10m4 0h4M3 18h3m4 0h11" />
      <circle cx="10" cy="6" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="8" cy="18" r="2" />
    </svg>
  </button>
  <div class="more" bind:this={menu}>
    <button
      class="icon-btn"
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
        <button
          role="menuitem"
          disabled={refreshing}
          on:click={() => {
            close();
            onRefresh();
          }}
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
        <button role="menuitem" on:click={expand}>Open in full tab</button>
        <button
          role="menuitem"
          on:click={() => {
            close();
            onLock();
          }}
        >
          Lock wallet
        </button>
      </div>
    {/if}
  </div>
  {#if network === 'testnet'}<strong>Testnet4 · Test bitcoin only</strong>{/if}
  <NetworkActivityBar {refreshing} />
</header>

<style>
  header {
    position: relative;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 4px;
    padding: 12px 10px 12px 16px;
    border-bottom: 1px solid var(--line);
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
