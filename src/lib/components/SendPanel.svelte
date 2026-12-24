<script lang="ts">
  import { onDestroy } from 'svelte';
  import QRScannerPopup from './QRScannerPopup.svelte';
  import { getNextChangeAddress, walletStore } from '$lib/stores/wallet';
  import { blockchain, type RecommendedFees } from '$lib/services/blockchain';
  import { qr, type SendQrHandoff } from '$lib/services/qr';
  import {
    extractRecipient,
    previewSend,
    sameSendReview,
    validFeeRate,
    type SendReview,
  } from '$lib/services/sendPreview';

  let {
    onCancel,
    onReady,
    fiatSymbol,
    btcRateForFiat,
  }: {
    onCancel: () => void;
    onReady: (handoff: SendQrHandoff) => void;
    fiatSymbol: string;
    btcRateForFiat: number;
  } = $props();

  const tiers = [
    { key: 'economyFee', label: 'Eco' },
    { key: 'hourFee', label: '1 hr' },
    { key: 'halfHourFee', label: '30 min' },
    { key: 'fastestFee', label: 'Fast' },
  ] as const;
  let tier = $state<(typeof tiers)[number]['key']>('hourFee');
  let recipient = $state('');
  let amount = $state('');
  let scanning = $state(false);
  let pasteError = $state('');
  let fees = $state.raw<RecommendedFees | null>(null);
  let feeError = $state(false);
  let reviewed = $state.raw<SendReview | null>(null);
  let busy = $state(false);
  let notice = $state('');
  let destroyed = false;
  let network = $derived($walletStore.network);
  let changeAddress = $derived.by(() => {
    if (!$walletStore.hdState) return '';
    try {
      return getNextChangeAddress()?.address ?? '';
    } catch {
      return '';
    }
  });
  let preview = $derived(
    previewSend({
      wallet: $walletStore,
      recipient,
      amount,
      feeRate: fees?.[tier],
      changeAddress,
    }),
  );
  let summary = $derived(reviewed ?? preview.review);

  onDestroy(() => {
    destroyed = true;
  });

  function btc(sats: number) {
    return (sats / 1e8).toFixed(8);
  }

  function fiat(sats: number) {
    if (!sats || !Number.isFinite(btcRateForFiat) || btcRateForFiat <= 0) return '';
    const value = (sats / 1e8) * btcRateForFiat;
    return `≈ ${fiatSymbol}${value.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  async function loadFees(chain: typeof network) {
    feeError = false;
    fees = null;
    try {
      blockchain.setNetwork(chain);
      await blockchain.loadAndApplyProviders(chain);
      if (destroyed || chain !== network) return;
      const estimates = await blockchain.getFeeEstimates();
      if (destroyed || chain !== network) return;
      if (!tiers.some(({ key }) => validFeeRate(estimates?.[key]))) throw new Error();
      fees = estimates;
    } catch {
      if (!destroyed && chain === network) feeError = true;
    }
  }

  $effect(() => {
    void loadFees(network);
  });

  function useRecipient(text: string) {
    scanning = false;
    recipient = extractRecipient(text);
    pasteError = recipient ? '' : 'No Bitcoin address found.';
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      if (!destroyed && !reviewed && !scanning) useRecipient(text);
    } catch {
      pasteError = 'Paste directly into the address field instead.';
    }
  }

  function backToForm(message = '') {
    reviewed = null;
    notice = message;
  }

  function stillCurrent(snapshot: SendReview) {
    if (destroyed) return false;
    if (sameSendReview(snapshot, preview.review)) return true;
    backToForm('Fees or wallet inputs changed. Review the updated details before continuing.');
    return false;
  }

  $effect(() => {
    if (reviewed && !busy) stillCurrent(reviewed);
  });

  async function confirm() {
    const snapshot = reviewed;
    if (busy || !snapshot || !stillCurrent(snapshot)) return;
    busy = true;
    notice = '';
    try {
      await loadFees(snapshot.network);
      if (feeError) {
        backToForm();
        return;
      }
      if (!stillCurrent(snapshot)) return;
      const handoff = await qr.generateSendQR(
        snapshot.recipient,
        snapshot.amountSats,
        snapshot.feeSats,
        '',
        snapshot.addressType,
        snapshot.firstInputPath,
        snapshot.network,
        snapshot.utxosJson,
        snapshot.changeAddress,
      );
      if (stillCurrent(snapshot)) onReady(handoff);
    } catch {
      notice = 'Could not create the QR code for your phone.';
    } finally {
      busy = false;
    }
  }
</script>

{#if scanning}
  <QRScannerPopup onScan={useRecipient} onClose={() => (scanning = false)} cancelLabel="Back to send" />
{:else}
  <div class="send">
    {#if reviewed}
      <div class="field">
        <div class="row">
          <strong>Recipient</strong>
          <span class="muted">{reviewed.network === 'mainnet' ? 'Mainnet' : 'Testnet'}</span>
        </div>
        <div class="address">{reviewed.recipient}</div>
      </div>
      <div class="row muted">
        <span>{reviewed.inputCount} {reviewed.inputCount === 1 ? 'input' : 'inputs'}</span>
        <span>{reviewed.feeRate} sat/vB</span>
      </div>
    {:else}
      <div class="row">
        <span class="muted">Available</span>
        <div class="value">
          <strong>
            {$walletStore.isLoading || $walletStore.error ? '—' : `${btc(preview.availableSats)} BTC`}
          </strong>
          <small>{fiat(preview.availableSats)}</small>
        </div>
      </div>

      <div class="field">
        <div class="row">
          <label for="send-address">Recipient address</label>
          <div class="tools">
            <button type="button" class="btn-quiet" onclick={paste}>Paste</button>
            <button type="button" class="btn-quiet" onclick={() => (scanning = true)}>
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM21 14v4m-7 3h7" />
              </svg>
              Scan
            </button>
          </div>
        </div>
        <input
          id="send-address"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder={network === 'mainnet' ? 'bc1…' : 'tb1…'}
          bind:value={recipient}
          oninput={() => (pasteError = '')}
          onpaste={(event) => {
            const text = event.clipboardData?.getData('text');
            if (text) {
              event.preventDefault();
              useRecipient(text);
            }
          }}
          aria-invalid={!!recipient && !!preview.recipientError}
        />
        {#if pasteError || (recipient && preview.recipientError)}
          <span class="field-error" role="alert">{pasteError || preview.recipientError}</span>
        {/if}
      </div>

      <div class="field">
        <div class="row">
          <label for="send-amount">Amount (BTC)</label>
          <small>{fiat(preview.amountSats)}</small>
        </div>
        <div class="row">
          <input
            id="send-amount"
            type="text"
            inputmode="decimal"
            placeholder="0.00000000"
            bind:value={amount}
            aria-invalid={!!amount && !!preview.amountError}
          />
          <button
            type="button"
            class="btn-secondary max"
            disabled={!preview.maxSats}
            onclick={() => (amount = btc(preview.maxSats))}
          >
            Max
          </button>
        </div>
        {#if amount && preview.amountError}
          <span class="field-error" role="alert">{preview.amountError}</span>
        {/if}
      </div>

      <div class="field">
        <div class="row"><strong>Network fee</strong><span class="muted">sat/vB</span></div>
        {#if feeError}
          <div class="row">
            <span class="field-error" role="alert">Could not load network fees.</span>
            <button class="btn-quiet" type="button" onclick={() => loadFees(network)}>Retry</button>
          </div>
        {:else if !fees}
          <span class="muted" role="status">Loading fees…</span>
        {:else}
          <div class="tiers" role="group" aria-label="Network fee speed">
            {#each tiers as option}
              {@const rate = fees?.[option.key]}
              <button
                type="button"
                disabled={!validFeeRate(rate)}
                aria-pressed={tier === option.key}
                onclick={() => (tier = option.key)}
              >
                {option.label}
                <span>{validFeeRate(rate) ? rate : '—'}</span>
              </button>
            {/each}
          </div>
          {#if preview.fundingError}
            <span class={$walletStore.isLoading ? 'muted' : 'field-error'} role="status">
              {preview.fundingError}
            </span>
          {/if}
        {/if}
      </div>
    {/if}

    {#if summary}
      <div class="summary">
        <div class="row">
          <span>Recipient gets</span>
          <div class="value">
            {btc(summary.amountSats)} BTC
            {#if reviewed}<small>{fiat(summary.amountSats)}</small>{/if}
          </div>
        </div>
        <div class="row">
          <span>Estimated fee</span>
          <div class="value">
            {summary.feeSats.toLocaleString()} sats<small>{fiat(summary.feeSats)}</small>
          </div>
        </div>
        <div class="row total">
          <strong>Total</strong>
          <div class="value">
            <strong>{btc(summary.totalSats)} BTC</strong><small>{fiat(summary.totalSats)}</small>
          </div>
        </div>
      </div>
    {/if}
    {#if notice}<span class="field-error" role="alert">{notice}</span>{/if}
    {#if reviewed}
      <span class="muted">
        Scan the QR code with Bold on your phone to verify and send. Nothing is sent here.
      </span>
      <div class="actions">
        <button type="button" class="btn-secondary" disabled={busy} onclick={() => backToForm()}>
          Edit
        </button>
        <button type="button" class="btn-primary" disabled={busy} onclick={confirm}>
          {busy ? 'Preparing…' : 'Create QR code'}
        </button>
      </div>
    {:else}
      <div class="actions">
        <button type="button" class="btn-secondary" onclick={onCancel}>Cancel</button>
        <button
          type="button"
          class="btn-primary"
          disabled={!preview.review}
          onclick={() => {
            notice = '';
            reviewed = preview.review;
          }}
        >
          Review
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .send,
  .field,
  .summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    font-size: 13px;
    color: var(--color-text);
  }
  .field {
    gap: 6px;
  }
  .row,
  .tools {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  label,
  strong {
    font-weight: 600;
  }
  small,
  .muted {
    color: var(--muted);
    font: 400 12px/1.4 var(--font-regular);
  }
  small:empty {
    display: none;
  }
  input,
  .value,
  .address {
    min-width: 0;
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  input {
    flex: 1;
    font-size: 13px;
  }
  .value {
    display: grid;
    text-align: right;
  }
  .tools {
    gap: 4px;
  }
  .tools button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    width: auto;
    min-height: 26px;
    padding: 3px 6px;
    font-size: 12px;
  }
  .max {
    width: auto;
    padding-inline: 14px;
  }
  .tiers,
  .actions {
    display: grid;
    gap: 8px;
  }
  .tiers {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
  }
  .tiers button {
    display: grid;
    gap: 3px;
    border-radius: 10px;
    border: 1px solid var(--color-border);
    background: var(--color-cardBackground);
    color: var(--color-text);
    padding: 7px 2px;
    font-size: 12px;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .tiers button span {
    font: 600 12px var(--font-mono);
  }
  .tiers button[aria-pressed='true']:enabled {
    background: color-mix(in srgb, var(--accent) 10%, var(--color-cardBackground));
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .tiers button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .summary,
  .address {
    background: var(--color-cardBackground);
    padding: 12px;
    gap: 8px;
    border-radius: 12px;
    line-height: 1.4;
  }
  .total {
    padding-top: 8px;
    border-top: 1px solid var(--color-border);
  }
  .actions {
    grid-template-columns: 1fr 1.6fr;
  }
</style>
