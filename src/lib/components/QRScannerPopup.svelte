<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Html5Qrcode } from 'html5-qrcode';

  export let onScan: (text: string) => void | Promise<unknown>;
  export let onClose: () => void;
  export let cancelLabel = 'Cancel';
  let state: 'checking' | 'permission' | 'starting' | 'scanning' | 'processing' | 'error' = 'checking';
  let camera: Html5Qrcode | null = null;
  let disposed = false;
  const readerId = `qr-${crypto.randomUUID()}`;

  async function stop() {
    const active = camera;
    camera = null;
    if (active?.isScanning) await active.stop().catch(() => {});
  }

  async function scan(text: string) {
    if (disposed || state !== 'scanning') return;
    state = 'processing';
    await stop();
    if (disposed) return;
    try {
      await onScan(text);
    } finally {
      if (!disposed) state = 'error';
    }
  }

  async function start() {
    if (disposed || state === 'starting' || state === 'scanning') return;
    state = 'starting';
    await tick();
    if (disposed) return;
    try {
      const session = new Html5Qrcode(readerId);
      camera = session;
      await session.start({ facingMode: 'environment' }, { fps: 12, aspectRatio: 1 }, scan, () => {});
      if (disposed || camera !== session) {
        if (session.isScanning) await session.stop();
        return;
      }
      state = 'scanning';
    } catch {
      state = 'error';
    }
  }

  function permissionChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area !== 'local' || !changes.cameraPermissionGranted?.newValue || state !== 'permission') return;
    chrome.storage.local.remove('cameraPermissionGranted');
    void start();
  }
  async function checkPermission() {
    const permission = await navigator.permissions
      ?.query({ name: 'camera' as PermissionName })
      .catch(() => null);
    if (permission?.state === 'granted') await start();
    else state = 'permission';
  }
  function grant() {
    chrome.tabs.create({ url: chrome.runtime.getURL('permission-grant.html'), active: true });
  }
  onMount(() => {
    chrome.storage.onChanged.addListener(permissionChanged);
    void checkPermission();
    return () => {
      disposed = true;
      chrome.storage.onChanged.removeListener(permissionChanged);
      void stop();
    };
  });
</script>

<section class="panel-stack" aria-label="QR scanner">
  {#if state === 'permission'}
    <p class="hint">Allow camera access in a new Chrome tab, then return here to scan the QR code.</p>
    <button type="button" class="btn-primary" on:click={grant}>Grant camera permission</button>
  {:else if state === 'error'}
    <p class="hint">Couldn’t complete the scan. Check camera access and try again.</p>
    <button type="button" class="btn-secondary" on:click={checkPermission}>Retry camera</button>
  {:else}
    <p role="status" class="hint">
      {state === 'scanning'
        ? 'Hold the QR code in view.'
        : state === 'processing'
          ? 'Reading code…'
          : 'Checking camera…'}
    </p>
  {/if}
  <div id={readerId} class="reader" hidden={state !== 'scanning' && state !== 'starting'}></div>
  <button type="button" class="btn-quiet" on:click={onClose}>{cancelLabel}</button>
</section>

<style>
  .reader {
    max-width: 340px;
    width: 100%;
    margin: auto;
    overflow: hidden;
    border-radius: 12px;
  }
  .reader :global(video) {
    display: block;
    max-width: 100%;
    height: auto;
  }
</style>
