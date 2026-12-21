<script lang="ts">
  import { onMount } from 'svelte';
  import { storage } from '$lib/services/storage';
  import { hashPin, isPinValid, verifyPin, PIN_MIN_LENGTH, PIN_MAX_LENGTH } from '$lib/services/pin';
  import logo from '$lib/assets/bold-icon.png';
  import inverse from '$lib/assets/icon-inverted.png';
  import { themeName } from '$lib/styles/theme';

  export let pinHash: string | null;
  export let onVerified: (hash: string) => Promise<void>;
  let first: HTMLInputElement;
  let pin = '';
  let confirm = '';
  let error = '';
  let busy = false;
  onMount(() => first.focus());

  async function submit() {
    if (busy) return;
    error = '';
    if (pinHash && !verifyPin(pin, pinHash)) {
      error = 'Incorrect PIN. Try again.';
      pin = '';
      first.focus();
    } else if (!isPinValid(pin)) {
      error = `Enter ${PIN_MIN_LENGTH}–${PIN_MAX_LENGTH} digits.`;
    } else if (!pinHash && pin !== confirm) {
      error = 'The PINs don’t match.';
    }
    if (error) return;
    busy = true;
    try {
      const hash = pinHash || hashPin(pin);
      if (!pinHash) await storage.set('pinHash', hash);
      pin = confirm = '';
      await onVerified(hash);
    } catch {
      error = 'Could not open wallet. Try again.';
    } finally {
      busy = false;
    }
  }
</script>

<form class="panel-stack" on:submit|preventDefault={submit}>
  <img width="54" height="54" src={$themeName === 'darkPolished' ? inverse : logo} alt="Bold Bitcoin" />
  <div>
    <h1>{pinHash ? 'Unlock wallet' : 'Set a PIN'}</h1>
    <p class="hint">
      {pinHash
        ? 'Enter your PIN to open this extension.'
        : `Use ${PIN_MIN_LENGTH}–${PIN_MAX_LENGTH} digits. You’ll need your PIN each time you open the extension.`}
    </p>
  </div>
  <input
    type="password"
    bind:this={first}
    bind:value={pin}
    inputmode="numeric"
    autocomplete="off"
    maxlength={PIN_MAX_LENGTH}
    aria-label="PIN"
    placeholder="PIN"
    aria-invalid={!!error}
  />
  {#if !pinHash}
    <input
      type="password"
      bind:value={confirm}
      inputmode="numeric"
      autocomplete="off"
      maxlength={PIN_MAX_LENGTH}
      aria-label="Confirm PIN"
      placeholder="Confirm PIN"
      aria-invalid={!!error}
    />
  {/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
  <button class="btn-primary" disabled={busy}>{pinHash ? 'Unlock' : 'Set PIN'}</button>
</form>

<style>
  form {
    text-align: center;
    max-width: 320px;
    margin: auto;
  }
  img {
    margin: auto;
  }
  p {
    margin-top: 8px;
  }
  input {
    text-align: center;
    letter-spacing: 0.3em;
    font-size: 18px;
  }
  input::placeholder {
    letter-spacing: normal;
    font-size: 14px;
  }
</style>
