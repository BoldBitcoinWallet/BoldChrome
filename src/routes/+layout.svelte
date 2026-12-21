<script lang="ts">
	import '@fontsource-variable/inter';
	import '@fontsource-variable/jetbrains-mono';
	import { onMount } from 'svelte';
	import { applyTheme, resolveThemePreference } from '$lib/styles/theme';
	import { storage } from '$lib/services/storage';

	let { children } = $props();

	let ready = $state(false);
	onMount(() => {
		applyTheme(resolveThemePreference(null));
		if (!globalThis.chrome?.storage?.local) {
			ready = true;
			return;
		}
		void storage.get<'light' | 'dark'>('theme')
			.then(stored => applyTheme(resolveThemePreference(stored)))
			.finally(() => { ready = true; });
	});
</script>

<svelte:head>
	<title>Bold Wallet</title>
	<!-- Same assets as extension manifest (generated from bold-icon.png) — correct tab icon in full-window / tab mode -->
	<link rel="icon" type="image/png" sizes="16x16" href="/icons/icon16.png" />
	<link rel="icon" type="image/png" sizes="48x48" href="/icons/icon48.png" />
</svelte:head>

{#if ready}
	{@render children()}
{/if}
