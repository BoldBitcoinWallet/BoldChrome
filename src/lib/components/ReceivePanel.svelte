<script lang="ts">
  import { qr } from '$lib/services/qr';
  export let address: string;
  export let path: string;
  export let network: 'mainnet' | 'testnet';
  let feedback = '';
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      feedback = 'Address copied';
    } catch {
      feedback = 'Select and copy the address above.';
    }
  }
  $: image = qr.generateAddressQR(address);
</script>

<div class="panel-stack">
  <p class="eyebrow">{network === 'testnet' ? 'Testnet4 only' : 'Bitcoin mainnet'}</p>
  {#await image}
    <p role="status">Preparing QR code…</p>
  {:then src}
    <img class="qr-image" {src} alt="QR code for the receive address below" />
  {:catch}
    <p class="field-error" role="alert">QR code unavailable. Copy the address below.</p>
  {/await}
  <code>{address}</code>
  {#if path}<p class="hint">{path}</p>{/if}
  <button class="btn-primary" on:click={copy}>Copy address</button>
  {#if feedback}<p class="hint" role="status">{feedback}</p>{/if}
</div>

<style>
  .panel-stack {
    text-align: center;
  }
  code {
    font: 550 14px/1.55 var(--font-mono);
    overflow-wrap: anywhere;
    user-select: all;
  }
  img {
    max-width: 218px;
    image-rendering: pixelated;
  }
</style>
