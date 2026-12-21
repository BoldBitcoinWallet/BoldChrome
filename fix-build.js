// SvelteKit loads route-specific CSS with each JS chunk. Never guess a route
// number or rewrite generated HTML; fail the build if packaging lost an asset.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('./build/', import.meta.url));
function asset(name) {
  const file = join(root, name);
  assert(statSync(file).isFile() && statSync(file).size, `Missing or empty ${name}`);
  return file;
}
const manifest = JSON.parse(readFileSync(asset('manifest.json'), 'utf8'));
const packageVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, packageVersion, 'Bump static/manifest.json with package.json for a release');
assert.equal(manifest.version_name, `v${packageVersion}`, 'version_name must match the release');
assert.equal(manifest.side_panel.default_path, 'popup.html');
asset(manifest.background.service_worker);
for (const icon of Object.values(manifest.icons)) asset(icon);
for (const name of [
  'index.html',
  'popup.html',
  'permission.html',
  'scanner.html',
  'permission-grant.html',
]) {
  const html = readFileSync(asset(name), 'utf8');
  assert.match(html, /<link\b[^>]*rel="stylesheet"[^>]*href="\/app\.css"/, name);
  assert.match(html, /<script\b[^>]*src="/, `No entry script in ${name}`);
  assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)/, `Inline script in ${name}`);
  for (const [, url] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) asset(url);
}
const assets = 'app/immutable/assets';
const files = readdirSync(join(root, assets));
const css = files
  .filter((name) => name.endsWith('.css'))
  .map((name) => readFileSync(asset(`${assets}/${name}`), 'utf8'))
  .join('\n');
assert.match(css, /\.popup-root\b/, 'Missing compiled panel styles');
assert.match(css, /\.wallet-settings-sheet\b/, 'Missing settings styles');
assert.match(css, /@font-face/, 'Missing bundled fonts');
for (const [, url] of css.matchAll(/url\(["']?(\/[^"')]+)["']?\)/g)) asset(url);
console.log('Verified extension pages, background worker, icons, styles and fonts.');
