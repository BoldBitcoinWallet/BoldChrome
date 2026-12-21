<script lang="ts">
  import { onMount } from 'svelte';
  import {
    curatedProviderUrls,
    exclusiveEnable,
    hostnameFromMempoolApiBase,
    isValidProviderUrl,
    loadDefaultMempoolProviderEntries,
    normalizeProviderUrl,
    providerUrlMatchesNetwork,
    type MempoolProviderEntry,
  } from '$lib/services/mempoolProvidersStore';
  import { ensureMempoolHostPermission } from '$lib/services/mempoolHostPermission';
  import { normalizeMempoolApiRoot } from '$lib/services/mempoolApiBase';
  import { getHostQuality, subscribeMempoolHealth } from '$lib/services/mempoolHealth';
  import { probeMempoolApiBase, probeMempoolApiBasesOnce } from '$lib/services/providerHealthPoller';

  export let network: 'mainnet' | 'testnet';
  export let entries: MempoolProviderEntry[];
  export let disabled: boolean;
  export let pending: boolean;
  export let onChange: (next: MempoolProviderEntry[]) => void;
  let url = '';
  let error = '';
  let busy = false;
  let reset = false;
  let health = new Map<string, string>();
  const labels = { fine: 'Healthy', slow: 'Slow', bad: 'Unreachable' };
  $: curated = new Set(curatedProviderUrls(network));
  $: pending = busy || !!url.trim() || reset;
  $: primary = entries.find((e) => e.enabled)?.url;
  $: health = getHealth(entries);

  function getHealth(list: MempoolProviderEntry[]) {
    return new Map(
      list.map((entry) => {
        const q = getHostQuality(normalizeMempoolApiRoot(entry.url));
        return [entry.url, q ? labels[q] : 'Not checked'];
      }),
    );
  }
  onMount(() => subscribeMempoolHealth(() => (health = getHealth(entries))));

  async function perform(action: () => Promise<void>) {
    if (disabled || busy) return;
    busy = true;
    error = '';
    try {
      await action();
    } catch {
      error = 'Chrome couldn’t access this server. Check its address and permissions.';
    } finally {
      busy = false;
    }
  }

  async function allowed(endpoint: string) {
    if (await ensureMempoolHostPermission(endpoint)) return true;
    error = 'Host access was denied. Allow it in Chrome or choose a different server.';
    return false;
  }

  async function add() {
    const endpoint = normalizeProviderUrl(url);
    if (!isValidProviderUrl(endpoint) || !providerUrlMatchesNetwork(endpoint, network)) {
      error = `Enter a valid HTTP or HTTPS URL for ${network === 'testnet' ? 'Testnet4' : 'mainnet'}.`;
      return;
    }
    if (!(await allowed(endpoint))) return;
    if (!(await probeMempoolApiBase(endpoint))) {
      error = 'No valid response. Check the server URL and API path.';
      return;
    }
    onChange(exclusiveEnable(endpoint, entries));
    url = '';
  }

  async function toggle(entry: MempoolProviderEntry) {
    if (!entry.enabled && !(await allowed(entry.url))) return;
    onChange(entries.map((e) => (e.url === entry.url ? { ...e, enabled: !entry.enabled } : e)));
  }
</script>

<div class="editor">
  <label for="custom-provider">Use your own server</label>
  <div class="custom">
    <input
      type="url"
      id="custom-provider"
      autocomplete="off"
      spellcheck="false"
      disabled={busy || disabled}
      placeholder={network === 'testnet' ? 'https://host/testnet4/api' : 'https://host/api'}
      bind:value={url}
      on:input={() => (error = '')}
    />
    <button
      class="btn-secondary"
      disabled={disabled || busy || !url.trim()}
      on:click={() => perform(add)}
    >
      Verify
    </button>
  </div>
  {#if url.trim()}
    <p class="hint">Verify to use only this server, or clear the URL to keep your selection.</p>
  {/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
  <div class="toolbar">
    <h3 class="eyebrow">Servers</h3>
    <button
      disabled={disabled || busy}
      on:click={() => perform(() => probeMempoolApiBasesOnce(entries.map((e) => e.url)))}
    >
      Check all
    </button>
    <button disabled={disabled || busy} on:click={() => (reset = !reset)}>Defaults</button>
  </div>
  {#if reset}
    <div class="reset">
      <p>Replace this list with public servers? Custom servers will be removed when you save.</p>
      <button
        on:click={() => {
          onChange(loadDefaultMempoolProviderEntries(network));
          reset = false;
        }}
      >
        Restore defaults
      </button>
      <button on:click={() => (reset = false)}>Cancel</button>
    </div>
  {/if}
  <ul>
    {#each entries as entry (entry.url)}
      {@const custom = !curated.has(entry.url)}
      {@const name = custom ? normalizeMempoolApiRoot(entry.url) : hostnameFromMempoolApiBase(entry.url)}
      <li>
        <div class="server">
          <div>
            <span class="host" title={entry.url}>{name}</span>
            <small>
              {entry.enabled ? (primary === entry.url ? 'Primary' : 'Backup') : 'Off'} ·
              <span
                class:healthy={health.get(entry.url) === 'Healthy'}
                class:bad={health.get(entry.url) === 'Unreachable'}
              >
                {health.get(entry.url)}
              </span>
            </small>
          </div>
          <button
            class="toggle"
            role="switch"
            aria-label={name}
            aria-checked={entry.enabled}
            disabled={disabled || busy}
            on:click={() => perform(() => toggle(entry))}
          ></button>
        </div>
        {#if custom || (entry.enabled && primary !== entry.url)}
          <div class="links">
            {#if entry.enabled && primary !== entry.url}
              <button
                disabled={disabled || busy}
                on:click={() => onChange([entry, ...entries.filter((e) => e !== entry)])}
              >
                Make primary
              </button>
            {/if}
            {#if custom}
              <button
                class="bad"
                disabled={disabled || busy}
                on:click={() => onChange(entries.filter((e) => e !== entry))}
              >
                Remove
              </button>
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
</div>

<style>
  .editor {
    display: grid;
    gap: 8px;
    grid-template-columns: minmax(0, 1fr);
    font-size: 13px;
  }
  label {
    font-weight: 600;
  }
  .custom,
  .toolbar,
  .server,
  .links {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .custom input {
    flex: 1;
  }
  .toolbar h3 {
    margin-right: auto;
  }
  button:not(.btn-secondary, .toggle) {
    color: var(--accent);
    font-weight: 600;
    padding: 5px;
    font-size: 12px;
  }
  button:not(.btn-secondary, .toggle):hover {
    text-decoration: underline;
  }
  .reset {
    padding: 10px;
    background: var(--color-cardBackground);
    border-radius: 10px;
  }
  ul {
    padding: 0;
    list-style: none;
    border-radius: 12px;
    border: 1px solid var(--line);
  }
  li {
    padding: 11px 12px;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  .server {
    justify-content: space-between;
  }
  .host {
    overflow-wrap: anywhere;
    font-weight: 560;
  }
  small {
    display: block;
    color: var(--muted);
    margin-top: 3px;
    font-size: 12px;
  }
  .healthy {
    color: var(--positive);
  }
  .editor .bad,
  .editor button.bad {
    color: var(--negative);
  }
  .toggle {
    width: 38px;
    height: 22px;
    flex: none;
    border-radius: 16px;
    background: var(--muted);
    padding: 3px;
  }
  .toggle::after {
    display: block;
    content: '';
    background: white;
    width: 16px;
    height: 16px;
    border-radius: 50%;
  }
  .toggle[aria-checked='true'] {
    background: var(--accent);
  }
  .toggle[aria-checked='true']::after {
    background: var(--color-background);
    transform: translateX(16px);
  }
  .links {
    margin: 3px 0 -5px -5px;
  }
</style>
