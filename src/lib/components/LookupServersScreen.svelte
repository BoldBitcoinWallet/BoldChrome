<script lang="ts">
  import { onDestroy } from 'svelte';
  import MempoolProvidersEditor from './MempoolProvidersEditor.svelte';
  import {
    activeProviderUrls,
    loadDefaultMempoolProviderEntries,
    hostnameFromMempoolApiBase,
    type MempoolProviderEntry,
  } from '$lib/services/mempoolProvidersStore';
  import { probeMempoolApiBasesOnce } from '$lib/services/providerHealthPoller';
  import { getHostQuality } from '$lib/services/mempoolHealth';
  import { normalizeMempoolApiRoot } from '$lib/services/mempoolApiBase';

  export let network: 'mainnet' | 'testnet';
  export let entries: MempoolProviderEntry[];
  export let onboarding = false;
  export let refreshing = false;
  export let onSave: (draft: MempoolProviderEntry[]) => Promise<void>;

  // A fresh editor owns its draft. Closing the dialog discards it without
  // changing the network client, the header or the stored preferences.
  let draft = entries.length ? entries.slice() : loadDefaultMempoolProviderEntries(network);
  let pending = false;
  let saving = false;
  let error = '';
  let disposed = false;
  onDestroy(() => {
    disposed = true;
  });
  $: active = activeProviderUrls(draft);
  $: dirty = JSON.stringify(entries) !== JSON.stringify(draft);

  async function save() {
    if (!active.length || saving || pending || refreshing) return;
    error = '';
    saving = true;
    try {
      await probeMempoolApiBasesOnce(active);
      if (disposed) return;
      if (
        !active.some((url) => {
          const quality = getHostQuality(normalizeMempoolApiRoot(url));
          return quality === 'fine' || quality === 'slow';
        })
      ) {
        error = 'No enabled server responded. Check network access or try another server.';
        return;
      }
      await onSave(draft);
    } catch {
      error = 'Could not save providers. Check your server permissions and try again.';
    } finally {
      saving = false;
    }
  }
</script>

<section class="panel-stack">
  {#if onboarding}<h1>Lookup servers</h1>{/if}
  <div class="panel-stack intro">
    <h3>{network === 'mainnet' ? 'Mainnet' : 'Testnet4'} · {active.length} enabled</h3>
    <p class="hint">
      Enabled servers can see wallet address queries. Use only your own server for private lookups.
    </p>
  </div>
  <MempoolProvidersEditor
    {network}
    entries={draft}
    disabled={saving}
    bind:pending
    onChange={(list) => {
      draft = list;
      error = '';
    }}
  />
  <div class="footer">
    {#if error}<p class="field-error" role="alert">{error}</p>{/if}
    {#if !active.length}
      <p class="hint">Enable at least one provider to continue.</p>
    {:else}
      <p class="hint">
        Primary: <strong>{hostnameFromMempoolApiBase(active[0])}</strong>{active.length > 1
          ? ` + ${active.length - 1} backup${active.length === 2 ? '' : 's'}`
          : ''}
      </p>
    {/if}
    <button
      class="btn-primary"
      disabled={refreshing || saving || pending || !active.length || (!dirty && !onboarding)}
      on:click={save}
    >
      {refreshing
        ? 'Finishing wallet sync…'
        : saving
          ? 'Checking servers…'
          : onboarding
            ? 'Continue'
            : 'Save providers'}
    </button>
  </div>
</section>

<style>
  .intro {
    gap: 5px;
  }
  .footer {
    position: sticky;
    bottom: -18px;
    padding: 12px 0 18px;
    margin-bottom: -18px;
    background: var(--color-background);
    border-top: 1px solid var(--line);
    display: grid;
    gap: 8px;
    overflow-wrap: anywhere;
  }
  strong {
    color: var(--color-text);
  }
</style>
