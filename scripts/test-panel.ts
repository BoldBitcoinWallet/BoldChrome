/** Exercise the packaged panel offline. Uses only a disposable browser and fixture wallet. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { bip32, hdWallet } from '../src/lib/services/hdwallet.ts';
import {
  descriptorChecksum,
  masterFingerprintFromPubKey,
} from '../src/lib/services/outputDescriptor.ts';

const origin = 'http://localhost:48633';
const privateHost = 'my-long-private-mempool-server.example';
const digest = (s: string) => createHash('sha256').update(s).digest();
const root = bip32.fromSeed(digest('offline Bold panel fixture'));
const publicKey = Buffer.from(root.publicKey).toString('hex');
const account = root.derive(84).derive(0).derive(0).neutered().toBase58();
const body = `wpkh([${masterFingerprintFromPubKey(publicKey)}/84'/0'/0']${account}/0/*)`;
const [funded, receive] = hdWallet.deriveAddresses(
  {
    publicKey,
    chainCode: '',
    network: 'mainnet',
    accountXpubs: { 'segwit-native': account },
  },
  'segwit-native',
  2,
);

function phoneResponse(code: string) {
  const key = digest(code);
  const cipher = Buffer.from(root.publicKey.map((v, i) => v ^ key[i % key.length]));
  const r = Buffer.concat([cipher, digest(publicKey + code).subarray(0, 2)]).toString('base64');
  return JSON.stringify({
    t: 'boldbind',
    v: 2,
    r,
    d: { segwitNative: `${body}#${descriptorChecksum(body)}` },
  });
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 320, height: 568 }, serviceWorkers: 'block' });
try {
  page.setDefaultTimeout(5000);
  const requests: string[] = [];
  let fee = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.fulfill({ path: join('build', url.pathname) });
    requests.push(url.href);
    if (url.hostname !== privateHost || route.request().method() !== 'GET') {
      errors.push(`Unexpected request: ${url.href}`);
      return route.abort();
    }
    const path = url.pathname;
    if (path.endsWith('/tip/hash')) return route.fulfill({ body: 'a'.repeat(64) });
    if (path.endsWith('/prices')) return route.fulfill({ json: { USD: 87654 } });
    if (path.endsWith('/recommended'))
      return route.fulfill({
        json: fee ? { hourFee: fee, fastestFee: 15, halfHourFee: 12, economyFee: 5 } : {},
      });
    const first = path.includes(funded.address);
    if (path.endsWith('/utxo'))
      return route.fulfill({
        json: first
          ? [
              {
                txid: 'f'.repeat(64),
                vout: 0,
                value: 1250000,
                status: { confirmed: true },
              },
            ]
          : [],
      });
    if (path.endsWith('/txs')) return route.fulfill({ json: [] });
    const stats = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
    return route.fulfill({
      json: {
        chain_stats: first ? { ...stats, tx_count: 1, funded_txo_sum: 1250000 } : stats,
        mempool_stats: stats,
      },
    });
  });
  await page.addInitScript({ path: 'scripts/panel-fixture.js' });
  const read = (key: string) => page.evaluate((k) => Reflect.get(window, 'fixture')[k], key);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const escape = () => page.keyboard.press('Escape');
  const decodeQr = (alt: string) =>
    page.getByAltText(alt).evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      const w = (canvas.width = img.naturalWidth);
      const h = (canvas.height = img.naturalHeight);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const result = Reflect.get(window, 'jsQR')(ctx.getImageData(0, 0, w, h).data, w, h);
      if (!result) throw new Error(`Cannot decode ${img.alt}`);
      return result.data as string;
    });
  await page.goto(`${origin}/permission-grant.html`);
  await page.getByText('Camera access denied').waitFor();
  assert.equal(await read('cameraPermissionGranted'), undefined);
  await page.goto(`${origin}/popup.html`);
  await page.addScriptTag({ path: 'node_modules/jsqr/dist/jsQR.js' });
  await button('Bind wallet').click();
  const pairing = await decodeQr('Pairing code for the Bold mobile wallet');
  assert.match(pairing, /^pairing_code=\d{6}$/);
  await button('I’ve scanned the code').click();
  await button('Grant camera permission').click();
  assert.equal(await read('openedTab'), `${origin}/permission-grant.html`);
  await button('Paste response instead').click();
  await page.getByLabel('Phone response').fill(phoneResponse(pairing.split('=')[1]));
  await button('Connect wallet').click();
  await page.getByRole('heading', { name: 'Lookup servers' }).waitFor();
  assert.equal(await read('chainCode'), undefined);
  assert.equal(JSON.parse(await read('accountXpubs'))['segwit-native'], account);
  assert.deepEqual(requests, []);
  await page.getByLabel('Use your own server').fill(`https://${privateHost}`);
  assert(await button('Continue').isDisabled());
  await button('Verify').click();
  await page.getByText(/Host access was denied/).waitFor();
  assert.deepEqual(requests, []);
  await page.evaluate(() => (Reflect.get(window, 'fixture').allowHost = true));
  await button('Verify').click();
  await button('Continue').click();
  await page.getByPlaceholder('PIN', { exact: true }).fill('1234');
  await page.getByPlaceholder('Confirm PIN').fill('1234');
  assert(requests.length && requests.every((url) => url.endsWith('/tip/hash')));
  await button('Set PIN').click();
  await button('Send').click({ timeout: 45000 });
  assert(requests.some((url) => url.includes('/address/')));
  await page.getByText('Could not load network fees.').waitFor();
  assert(await button('Review').isDisabled());
  fee = 8;
  await button('Retry').click();
  await button('Scan').click();
  await button('Back to send').click();
  await page.locator('#send-amount').fill('0.001');
  assert(await button('Review').isDisabled());
  await page.locator('#send-address').fill(receive.address);
  await button('Max').click();
  await button('Review').click();
  fee = 10;
  await button('Create QR code').click();
  await page.getByText(/Fees or wallet inputs changed/).waitFor();
  await button('Max').click();
  await button('Review').click();
  await button('Create QR code').click();
  const fields = (await decodeQr('Unsigned payment request for the Bold app')).split('|');
  assert.equal(fields.length, 9);
  assert.deepEqual(fields.slice(0, 3), [receive.address, '1248600', '1400']);
  assert.deepEqual(fields.slice(4, 7), ['segwit-native', funded.path, 'mainnet']);
  assert.equal(JSON.parse(fields[7])[0].address, funded.address);
  await escape();
  await button('Receive').click();
  await page.getByText(receive.address, { exact: true }).waitFor();
  assert.equal(await decodeQr('QR code for the receive address below'), receive.address);
  await button('Copy address').click();
  assert.equal(await read('copied'), receive.address);
  await escape();
  assert(await button('Receive').evaluate((el) => document.activeElement === el));
  await button('Settings').click();
  await page.getByRole('switch', { name: 'Dark theme' }).click();
  assert.equal(await page.getByRole('radio', { name: /Native SegWit/ }).count(), 0);
  await page.getByRole('tab', { name: 'Wallet' }).click();
  assert.equal(
    await page
      .getByRole('radio', { name: /Native SegWit/ })
      .getAttribute('aria-checked'),
    'true',
  );
  assert(!(await button('Unpair wallet').isVisible()));
  await page.getByRole('tab', { name: 'Advanced' }).click();
  assert(await button('Unpair wallet').isVisible());
  assert.equal(
    await page.getByRole('tab', { name: 'Advanced' }).getAttribute('aria-selected'),
    'true',
  );
  await escape();
  const providers = page.getByRole('button', { name: /^Network providers:/ });
  await providers.click();
  await page.getByRole('switch', { name: privateHost }).click();
  await escape();
  await providers.click();
  assert.equal(
    await page.getByRole('switch', { name: privateHost }).getAttribute('aria-checked'),
    'true',
  );
  await escape();
  for (const width of [320, 380, 480, 960]) {
    await page.setViewportSize({ width, height: 568 });
    assert(
      await page.evaluate(
        () =>
          [...document.querySelectorAll('main,header,.wallet')].every(
            (el) => el.scrollWidth <= el.clientWidth,
          ) && getComputedStyle(document.querySelector('header')!).display === 'grid',
      ),
    );
  }
  let delayedRefresh = false;
  await page.route(`https://${privateHost}/**`, async (route) => {
    if (!delayedRefresh) {
      delayedRefresh = true;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    await route.fallback();
  });
  await button('Refresh wallet').click();
  assert.equal(await button('Refresh wallet').count(), 0);
  await button('Refresh wallet').waitFor({ state: 'visible' });
  await button('More wallet actions').click();
  assert(await page.getByRole('menuitem', { name: 'Open in full tab' }).isVisible());
  assert.equal(await page.getByRole('menuitem', { name: 'Lock wallet' }).count(), 0);
  await page.keyboard.press('ArrowDown');
  await escape();
  await button('Lock wallet').click();
  await page.getByPlaceholder('PIN', { exact: true }).waitFor();
  assert(
    await page.getByPlaceholder('PIN', { exact: true }).evaluate((el) => document.activeElement === el),
  );
  assert.deepEqual(errors, []);
  console.log(
    'Packaged panel: bind, permissions, provider isolation, PIN, Send, Receive, keyboard and widths passed.',
  );
} catch (error) {
  console.error(errors, await page.locator('body').innerText());
  throw error;
} finally {
  await browser.close();
}
