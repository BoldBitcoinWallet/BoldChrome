<script lang="ts">
  import { qr, type SendQrHandoff } from '$lib/services/qr';
  import {
    UR_FRAME_INTERVAL_MS,
    createUrEncoder,
    urFountainWrapAfter,
    urFragmentCount,
    utf8ToUr,
  } from '$lib/services/sendUr';

  let { handoff }: { handoff: SendQrHandoff } = $props();

  let frameUrl = $state('');
  let frameIndex = $state(0);
  let totalParts = $state(1);
  let error = $state('');

  const displayFrame = $derived(totalParts > 0 ? (frameIndex % totalParts) + 1 : 1);

  $effect(() => {
    error = '';
    frameUrl = '';
    frameIndex = 0;
    totalParts = 1;

    if (handoff.mode === 'static') {
      frameUrl = handoff.dataUrl;
      return;
    }

    const ur = utf8ToUr(handoff.payload);
    if (!ur) {
      error = 'Could not create the QR code for your phone.';
      return;
    }

    const parts = urFragmentCount(ur);
    totalParts = parts;
    let encoder = createUrEncoder(ur);
    let emitted = 0;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const wrapAfter = urFountainWrapAfter(parts);

    const pushNext = async () => {
      if (cancelled) return;
      if (emitted > 0 && emitted % wrapAfter === 0) {
        encoder = createUrEncoder(ur);
      }
      const part = encoder.nextPart();
      const current = emitted;
      emitted += 1;
      try {
        const url = await qr.generatePlainQR(part, 'L');
        if (cancelled) return;
        frameUrl = url;
        frameIndex = current;
      } catch {
        if (!cancelled) error = 'Could not create the QR code for your phone.';
        return;
      }
      if (!cancelled) timer = setTimeout(() => void pushNext(), UR_FRAME_INTERVAL_MS);
    };

    void pushNext();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  });
</script>

<div class="handoff">
  {#if error}
    <p class="field-error" role="alert">{error}</p>
  {:else if frameUrl}
    <img class="qr-image" src={frameUrl} alt="Unsigned payment request for the Bold app" />
  {:else}
    <p class="hint" role="status">Preparing QR code…</p>
  {/if}

  {#if handoff.mode === 'animated' && frameUrl && !error}
    <p class="frame-label">Frame {displayFrame} of {totalParts}</p>
    <p class="hint">Large UTXO set — keep scanning until the other device finishes.</p>
  {/if}

  <p>Scan with Bold on your phone. Check the recipient, amount and fee before signing there.</p>
</div>

<style>
  .handoff {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .frame-label {
    margin: 0;
    text-align: center;
    font: 600 13px/1.4 var(--font-regular);
  }
  p {
    margin: 0;
  }
</style>
