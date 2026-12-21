<script lang="ts">
  import { onMount } from 'svelte';
  import { mempoolClient } from '$lib/services/mempoolClient';
  import { walletStore } from '$lib/stores/wallet';

  /** Page-level work that is not a mempool request: price refresh, save, switch. */
  export let refreshing = false;

  let inflight = 0;
  $: active =
    refreshing ||
    inflight > 0 ||
    $walletStore.isLoading ||
    $walletStore.isLoadingMoreTransactions;

  onMount(() => mempoolClient.subscribeActivity((count) => (inflight = count)));
</script>

<div
  class="activity"
  class:on={active}
  role="progressbar"
  aria-hidden={active ? undefined : 'true'}
  aria-label="Network activity"
  aria-valuetext={active ? 'In progress' : undefined}
>
  <span></span>
</div>

<style>
  .activity {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    overflow: hidden;
    pointer-events: none;
    opacity: 0;
  }
  .activity.on {
    opacity: 1;
  }
  .activity span {
    display: block;
    height: 100%;
    width: 38%;
    border-radius: 2px;
    background: var(--accent);
    animation: activity-slide 1.05s ease-in-out infinite;
  }
  @keyframes activity-slide {
    0% {
      transform: translateX(-130%);
    }
    100% {
      transform: translateX(340%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .activity span {
      width: 100%;
      animation: none;
    }
  }
</style>
