<script lang="ts">
  import GetStartedView from './GetStartedView.svelte';
  import QRScannerPopup from './QRScannerPopup.svelte';
  import { qr } from '$lib/services/qr';
  import { parseBoldBindQrPayload, isBoldBindResponse } from '$lib/services/extensionBind';
  export let onBound: () => Promise<void>;
  let step: 'welcome' | 'phone' | 'response' = 'welcome';
  let pairingImage = '';
  let paste = false;
  let response = '';
  let busy = false;
  let error = '';

  async function begin() {
    if (busy) return;
    error = '';
    if (!globalThis.chrome?.storage?.local) {
      error = 'Open the installed Bold extension in Chrome to bind a wallet.';
      return;
    }
    busy = true;
    try {
      pairingImage = await qr.generatePairingCodeQR();
      step = 'phone';
    } catch {
      error = 'Could not prepare the pairing QR. Try again.';
    } finally {
      busy = false;
    }
  }

  async function finish(raw: string) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const data = raw.trim();
      if (!parseBoldBindQrPayload(data) && !isBoldBindResponse(data)) {
        throw new Error('Use the response from Bind Extension in the Bold app.');
      }
      await qr.processScanedQR(data);
      qr.clearSession();
      response = '';
      await onBound();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not read the response.';
    } finally {
      busy = false;
    }
  }

  function back() {
    if (step === 'phone') qr.clearSession();
    step = step === 'response' ? 'phone' : 'welcome';
    paste = false;
    error = response = '';
  }
</script>

{#if step === 'welcome'}
  <GetStartedView onBind={begin} {busy} />
{:else}
  <section class="panel-stack">
    <div class="nav">
      <button class="btn-quiet" on:click={back} disabled={busy}>← Back</button>
      <span class="eyebrow">Step {step === 'phone' ? 1 : 2} of 2</span>
    </div>
    {#if step === 'phone'}
      <h1>Scan with your phone</h1>
      <p class="hint">
        Open the scanner in Bold Wallet and scan this code. Keep the response open on your phone.
      </p>
      <img class="qr-image" src={pairingImage} alt="Pairing code for the Bold mobile wallet" />
      <button class="btn-primary" on:click={() => (step = 'response')}>I’ve scanned the code</button>
    {:else}
      <h1>{paste ? 'Paste phone response' : 'Scan phone response'}</h1>
      {#if busy}
        <p role="status">Checking your wallet…</p>
      {:else if paste}
        <p class="hint">Tap the QR code on your phone to copy it. Paste the full response below.</p>
        <textarea
          bind:value={response}
          aria-label="Phone response"
          rows="5"
          autocomplete="off"
          spellcheck="false"></textarea>
        <button class="btn-primary" disabled={!response.trim()} on:click={() => finish(response)}>
          Connect wallet
        </button>
        <button
          class="btn-quiet"
          on:click={() => {
            paste = false;
            error = '';
          }}
        >
          Use camera
        </button>
      {:else}
        <QRScannerPopup
          onScan={finish}
          onClose={() => (paste = true)}
          cancelLabel="Paste response instead"
        />
      {/if}
    {/if}
  </section>
{/if}
{#if error}<p role="alert" class="field-error">{error}</p>{/if}

<style>
  .nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .nav button {
    padding-left: 0;
  }
  textarea {
    font: 12px/1.55 var(--font-mono);
    resize: vertical;
  }
  .field-error {
    margin-top: 14px;
  }
  img {
    max-width: min(290px, 48dvh);
  }
</style>
