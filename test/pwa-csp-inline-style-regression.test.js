'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n?/g, '\n');

test('PWA scripts never inject inline <style> elements that violate style-src self CSP', () => {
  const pwaDir = path.join(ROOT, 'pwa');
  const jsFiles = fs.readdirSync(pwaDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length > 0);
  for (const file of jsFiles) {
    const src = read(path.join('pwa', file));
    assert.doesNotMatch(
      src,
      /createElement\(\s*['"]style['"]\s*\)/,
      `pwa/${file} must not create inline <style> elements under strict style-src 'self' CSP`,
    );
  }

  const appCss = read('pwa/app.css');
  assert.match(appCss, /\.dx-admin-advanced-card\b/);
  assert.match(appCss, /\.dx-extra-toolbar\b/);

  const themeInit = read('pwa/theme-init.js');
  assert.match(themeInit, /\/app\\\/login/);
});
