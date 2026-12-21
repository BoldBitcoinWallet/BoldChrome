<script lang="ts">
  import logo from '$lib/assets/bold-icon.png';
  import inverse from '$lib/assets/icon-inverted.png';
  import { themeName } from '$lib/styles/theme';
  export let onBind: () => void;
  export let busy: boolean;
</script>

<section class="welcome">
  <div class="brand">
    <img src={$themeName === 'darkPolished' ? inverse : logo} width="42" height="42" alt="" />
    Bold Bitcoin
  </div>
  <h1>Connect your wallet</h1>
  <p>Track your balance and receive bitcoin here. Your keys and signing stay on your phone.</p>
  <ol>
    <li>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 19h2M10 5h4" />
      </svg>
      <div>
        <strong>Scan with your phone</strong>
        <p>Open Bold and scan the extension QR code.</p>
      </div>
    </li>
    <li>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M7 12h10M8 8h2m4 0h2m-8 8h2m4 0h2" />
      </svg>
      <div>
        <strong>Scan with this computer</strong>
        <p>Show your phone’s response QR code to the camera.</p>
      </div>
    </li>
  </ol>
  <button class="btn-primary" on:click={onBind} disabled={busy}>
    {busy ? 'Preparing QR code…' : 'Bind wallet'}
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12h16m-7-7 7 7-7 7" />
    </svg>
  </button>
  <p class="note">Watch-only extension</p>
</section>

<style>
  .brand,
  li {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .brand {
    font-size: 17px;
    font-weight: 700;
    letter-spacing: -0.04em;
    margin-bottom: clamp(24px, 5vh, 44px);
  }
  h1 {
    font-size: clamp(23px, 7vw, 29px);
    margin-bottom: 10px;
    letter-spacing: -0.04em;
  }
  p {
    color: var(--muted);
  }
  ol {
    padding: 0 16px;
    margin: 26px 0;
    background: var(--color-cardBackground);
    border: 1px solid var(--line);
    border-radius: 16px;
  }
  li {
    padding: 18px 0;
    align-items: flex-start;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  li p {
    font-size: 13px;
    margin-top: 4px;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-linejoin: round;
    stroke-linecap: round;
    stroke-width: 1.8;
  }
  li svg {
    width: 36px;
    height: 36px;
    flex: none;
    padding: 7px;
    color: var(--accent);
    background: color-mix(in srgb, currentColor 10%, transparent);
    border-radius: 10px;
  }
  button {
    width: 100%;
    min-height: 48px;
    font-size: 15px;
  }
  .note {
    font-size: 12px;
    text-align: center;
    margin-top: 14px;
  }
</style>
