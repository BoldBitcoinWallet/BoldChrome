#!/usr/bin/env node
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');

for (const file of [
  'src/routes/popup.html/+page.svelte',
  'src/routes/popup.html/+page.ts',
  'src/lib/stores/wallet.ts',
  'src/background.ts',
  'static/app.css',
  'static/manifest.json',
  'svelte.config.js',
  'vite.config.ts',
  'tsconfig.json',
]) {
  assert(existsSync(path.join(__dirname, file)), `Missing ${file}`);
}
const pkg = require('./package.json');
for (const dep of ['svelte', 'svelte-check', 'vite', 'tsx', 'sveltekit-adapter-chrome-extension']) {
  assert(existsSync(path.join(__dirname, 'node_modules', dep, 'package.json')), `Install ${dep}`);
}
assert.equal(
  require('./static/manifest.json').version,
  pkg.version,
  'Manifest version differs from package.json',
);
assert.equal(require('./build/manifest.json').version, pkg.version, 'Rebuild the extension');
import('./fix-build.js').catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
