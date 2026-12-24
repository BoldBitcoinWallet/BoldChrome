<script lang="ts">
  import { onMount, tick } from 'svelte';

  import NetworkActivityBar from '$lib/components/NetworkActivityBar.svelte';

  export let title: string;
  export let onClose: () => void;
  export let busy = false;
  export let refreshing = false;
  let dialog: HTMLDialogElement;
  let body: HTMLDivElement;
  let heading: HTMLHeadingElement;
  let lastTitle = title;

  // A new step reuses the dialog so the original trigger keeps focus on exit.
  $: if (title !== lastTitle) {
    lastTitle = title;
    void tick().then(() => {
      if (!dialog?.open) return;
      body.scrollTop = 0;
      heading.focus({ preventScroll: true });
    });
  }

  onMount(() => {
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  });
</script>

<dialog bind:this={dialog} aria-label={title} on:cancel|preventDefault={() => !busy && onClose()}>
  <div class="dialog-head">
    <h2 bind:this={heading} tabindex="-1">{title}</h2>
    <button class="icon-btn" aria-label="Close {title}" disabled={busy} on:click={onClose}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        aria-hidden="true"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
      >
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>
    <NetworkActivityBar {refreshing} />
  </div>
  <div class="dialog-body" bind:this={body}><slot /></div>
</dialog>

<style>
  dialog {
    width: min(440px, 100% - 24px);
    max-width: none;
    max-height: calc(100dvh - 24px);
    margin: auto;
    border: 1px solid var(--line);
    border-radius: 18px;
    padding: 0;
    background: var(--color-background);
    color: var(--color-text);
    box-shadow: 0 20px 56px #0003;
    overflow: hidden;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
  }
  dialog::backdrop {
    background: rgb(9 17 29 / 56%);
    backdrop-filter: blur(3px);
  }
  .dialog-head {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex: none;
    padding: 10px 12px 10px 18px;
    border-bottom: 1px solid var(--line);
  }
  .dialog-body {
    padding: 18px;
    overflow: auto;
    overscroll-behavior: contain;
  }
</style>
