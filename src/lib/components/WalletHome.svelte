<script lang="ts">
  import { afterUpdate, onDestroy } from 'svelte';
  import {
    walletStore,
    fetchMoreTransactions,
    type AddressTypeOption,
    type Transaction,
  } from '$lib/stores/wallet';

  export let address: string;
  export let addressType: AddressTypeOption;
  export let rate: number;
  export let currency: string;
  export let refreshing: boolean;
  export let syncError: string;
  export let onRetry: () => void;
  export let onSend: () => void;
  export let onReceive: () => void;

  const formats = {
    'segwit-native': 'Native SegWit',
    'segwit-nested': 'Compatible SegWit',
    legacy: 'Legacy',
  };
  let hidden = false;
  let feedback = '';
  let timer: ReturnType<typeof setTimeout>;
  let scroller: HTMLDivElement;
  let overflows = false;
  let seenCount = 0;
  onDestroy(() => clearTimeout(timer));

  afterUpdate(() => {
    overflows = !!scroller && scroller.scrollHeight > scroller.clientHeight + 8;
  });

  function onActivityScroll() {
    if (!scroller || scroller.scrollTop <= 0) return;
    overflows = scroller.scrollHeight > scroller.clientHeight + 8;
    if (!overflows || !$walletStore.hasMoreTransactions || $walletStore.isLoadingMoreTransactions) return;
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (remaining < 160) void fetchMoreTransactions();
  }

  // After a page actually grows the list, keep going while the user is still at the bottom.
  $: if ($walletStore.transactions.length !== seenCount) {
    const grew = $walletStore.transactions.length > seenCount && seenCount > 0;
    seenCount = $walletStore.transactions.length;
    if (grew && !$walletStore.isLoadingMoreTransactions) queueMicrotask(onActivityScroll);
  }
  $: balance = Number($walletStore.btc);
  $: money = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  $: error = syncError || $walletStore.error;
  $: syncing = refreshing || $walletStore.isLoading;
  $: firstLoad = syncing && !$walletStore.lastBalanceUpdate;
  $: explorer =
    $walletStore.network === 'testnet' ? 'https://mempool.space/testnet4' : 'https://mempool.space';

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      feedback = 'Copied';
    } catch {
      feedback = 'Copy failed';
    }
    clearTimeout(timer);
    timer = setTimeout(() => (feedback = ''), 2000);
  }
  function label(tx: Transaction) {
    if (tx.type === 'consolidation') return 'Consolidation';
    if (tx.status === 'pending') return tx.type === 'receive' ? 'Receiving' : 'Sending';
    return tx.type === 'receive' ? 'Received' : 'Sent';
  }
</script>

<div class="wallet" bind:this={scroller} on:scroll={onActivityScroll}>
  <section class="balance-card" aria-label="Wallet balance">
    <div class="heading">
      <h1 class="eyebrow">Bitcoin balance</h1>
      <button
        class="icon-btn"
        aria-label={hidden ? 'Show balance' : 'Hide balance'}
        on:click={() => (hidden = !hidden)}
      >
        <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
          <path d="M2 12q10-16 20 0-10 16-20 0Z" /><circle cx="12" cy="12" r="3" />
          {#if hidden}<path d="M3 3l18 18" />{/if}
        </svg>
      </button>
    </div>
    <div class="amount">
      {hidden
        ? '••••••'
        : firstLoad || (error && !$walletStore.lastBalanceUpdate)
          ? '—'
          : balance.toFixed(8)}
      <span>BTC</span>
    </div>
    <div class="fiat">
      {hidden
        ? '••••'
        : firstLoad
          ? '—'
          : error
            ? 'Balance may be out of date'
            : rate
              ? money.format(balance * rate)
              : 'Price unavailable'}
    </div>
    <div class="actions">
      <button class="btn-secondary" on:click={onSend} disabled={syncing || !!error}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19 19 5M6 5h13v13" /></svg>
        Send
      </button>
      <button class="btn-primary" on:click={onReceive} disabled={!address}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 5 5 19M5 6v13h13" /></svg>
        Receive
      </button>
    </div>
  </section>
  {#if address}
    <button
      class="address"
      on:click={copyAddress}
      title={address}
      aria-label="Copy receive address {address}"
    >
      <span>{formats[addressType]}<code>{address.slice(0, 8)}…{address.slice(-7)}</code></span>
      <span class="copy" aria-live="polite">
        {#if !feedback}<svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="8" y="8" width="12" height="13" rx="2" /><path d="M5 16H3V3h12v2" />
          </svg>{/if}
        {feedback || 'Copy'}
      </span>
    </button>
  {/if}
  {#if error}
    <div role="alert" class="field-error">
      {error}
      <button class="btn-quiet" disabled={syncing} on:click={onRetry}>Retry</button>
    </div>
  {/if}
  <section aria-label="Recent transactions">
    <div class="heading">
      <h2>Activity</h2>
    </div>
    {#if $walletStore.transactions.length}
      <ul>
        {#each $walletStore.transactions as tx (tx.txid)}
          {@const incoming = tx.type === 'receive'}
          {@const pending = tx.status === 'pending'}
          {@const value = tx.amount / 1e8}
          <li>
            <a
              href="{explorer}/tx/{tx.txid}"
              target="_blank"
              rel="noopener noreferrer"
              title="View {tx.txid} on mempool.space"
              class:incoming
              class:pending
            >
              <span class="direction">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {#if pending}<circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
                  {:else if tx.type === 'consolidation'}<path d="M4 7h16l-4-4m4 14H4l4 4" />
                  {:else}<path d={incoming ? 'M19 5 5 19M5 6v13h13' : 'M5 19 19 5M6 5h13v13'} />{/if}
                </svg>
              </span>
              <span>
                {label(tx)}<small>
                  {tx.status === 'confirmed'
                    ? new Date(tx.timestamp * 1000).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })
                    : tx.status}
                </small>
              </span>
              <span class="value">
                {hidden
                  ? '••••'
                  : `${incoming ? '+' : tx.type === 'send' ? '−' : ''}${value.toFixed(8).replace(/\.?0+$/, '')} BTC`}
                <small>{hidden ? '••••' : rate ? money.format(value * rate) : ''}</small>
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if $walletStore.isLoadingMoreTransactions}
        <p class="hint more" role="status">Loading…</p>
      {:else if !$walletStore.hasMoreTransactions}
        <p class="end">
          No more transactions
          <small>{$walletStore.transactions.length} in total</small>
        </p>
      {:else if !overflows}
        <button class="btn-quiet more" on:click={() => fetchMoreTransactions()}>Load more</button>
      {/if}
    {:else if !syncing && !error}
      <div class="empty">
        <strong>No transactions yet</strong>
        <p class="hint">Payments to this wallet will appear here.</p>
      </div>
    {/if}
  </section>
</div>

<style>
  .wallet {
    overflow: auto;
    padding: clamp(14px, 4.5vw, 24px);
    flex: 1;
  }
  .balance-card {
    padding: 12px 18px 18px;
    background: var(--color-cardBackground);
    border: 1px solid var(--line);
    border-radius: 18px;
    container-type: inline-size;
  }
  .heading,
  .address,
  .copy,
  a {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .heading button {
    color: var(--muted);
    margin-right: -6px;
  }
  svg {
    width: 18px;
    height: 18px;
    stroke: currentColor;
    stroke-width: 1.9;
    fill: none;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .amount {
    font-size: clamp(18px, 10.4cqi, 36px);
    font-weight: 680;
    letter-spacing: -0.05em;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .amount span {
    color: var(--muted);
    font-size: 0.53em;
    letter-spacing: 0;
  }
  .fiat {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 22px;
  }
  .btn-secondary {
    background: var(--color-background);
  }
  .address {
    text-align: left;
    width: 100%;
    padding: 12px 16px;
    border: 1px solid var(--line);
    border-radius: 12px;
    margin-top: 12px;
    color: var(--muted);
    font-size: 12px;
    gap: 6px;
  }
  code {
    display: block;
    margin-top: 3px;
    font: 550 13px var(--font-mono);
    color: var(--color-text);
  }
  .copy {
    color: var(--accent);
    gap: 5px;
    font-weight: 600;
  }
  .copy svg {
    width: 15px;
  }
  h2 {
    margin: 24px 0 12px;
  }
  ul {
    padding: 0;
    list-style: none;
  }
  li {
    border-top: 1px solid var(--line);
  }
  a {
    gap: 10px;
    text-decoration: none;
    color: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 14px 0;
  }
  a:hover,
  .address:hover {
    background: var(--color-cardBackground);
  }
  small {
    display: block;
    font: 400 12px/1.5 var(--font-regular);
    color: var(--muted);
    margin-top: 3px;
  }
  .direction {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: color-mix(in srgb, currentColor 9%, transparent);
  }
  .value {
    margin-left: auto;
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .incoming .direction,
  .incoming .value {
    color: var(--positive);
  }
  .pending .direction {
    color: var(--caution);
  }
  .field-error {
    margin-top: 16px;
  }
  .empty {
    text-align: center;
    padding: 30px 12px;
    background: var(--color-cardBackground);
    border-radius: 12px;
  }
  .more {
    display: flex;
    margin: 8px auto;
    font-size: 13px;
  }
  .end {
    margin: 12px 0 4px;
    text-align: center;
    color: var(--muted);
    font-size: 13px;
  }
</style>
