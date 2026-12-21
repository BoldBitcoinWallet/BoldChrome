# Bold Extension - Overview

### [On Chrome Store](https://chromewebstore.google.com/detail/bold-wallet/dpgigdojkmhknnoedgbkfdeilmlbdecf?hl=en&authuser=0)
![](https://lh3.googleusercontent.com/9mrv2g2VabIfR7efvsr2IPLGTHojthBE6b9At8amT6KC_49H1ceSdN5KBF4IyrClfjbnPMvgqmj5cD-3A6YBoAy2rw=s1600-w1600-h1000)

### Bold Extension is a Watch-only wallet:
- No private keys or keyshares imported.
- Track your wallet balance and transactions
- See and receive your deposit address(es)
- Initiate a bitcoin transaction signed via your Bold Wallet App

## Development and release

Use Node 20.19+ or 22.12+ and `npm ci`. No Google API key or `.env.local` is required.

1. Run `npm test` for offline bind, provider and payment-preview fixtures. Run `npm run check` for TypeScript and Svelte diagnostics; warnings fail the check.
2. Run `npm run build:prod` (or `npm run build`) and `npm run verify`. The build checks the actual packaged HTML, CSS, fonts, icons and background worker. Do not edit `build/` directly.
3. With Google Chrome installed, run `npm run test:panel`. This loads `build/popup.html` in an isolated browser with fixture storage, clipboard, permissions and mocked network requests. It never signs or broadcasts a payment.
4. In `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select `BoldChrome/build/`. Reload after rebuilding. Open Bold from the toolbar to test the native side panel. A Vite preview is not an extension and cannot access Chrome storage or host permissions.

Check the panel at 320, 380 and 480 px, a short 568 px height and in a full tab. Test both themes and keyboard focus. With a test wallet, scan the extension QR on the phone, then scan the phone response in Chrome. If the camera is unavailable, paste the same response. Verify the network provider selection, PIN, receive address, payment review and lock. Do not sign or broadcast during smoke tests.

## Styling

`src/app.html` links `static/app.css` for first paint, shared controls and focus styles. `src/routes/+layout.svelte` loads bundled Inter and JetBrains Mono and applies `src/lib/styles/theme.ts`. Keep screen layout and component-specific rules in the component that renders the markup. SvelteKit loads their hashed stylesheets with the route. Do not mirror them in `app.css` or hard-code chunk numbers. Inspect computed styles in the unpacked extension when moving markup between components.