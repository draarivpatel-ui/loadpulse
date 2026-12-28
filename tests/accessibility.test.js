import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');

// ---------- WCAG contrast helpers ----------
function hexToRgb(hex) {
  const c = hex.replace('#', '');
  return [parseInt(c.substr(0, 2), 16), parseInt(c.substr(2, 2), 16), parseInt(c.substr(4, 2), 16)];
}
function relLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(h1, h2) {
  const l1 = relLuminance(h1);
  const l2 = relLuminance(h2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractVar(css, name, theme) {
  const block = theme === 'dark'
    ? css.match(/\[data-theme="dark"\]\s*\{([^}]+)\}/)
    : css.match(/:root\s*\{([^}]+)\}/);
  if (!block) return null;
  const m = block[1].match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  return m ? m[1] : null;
}

// ---------- P1-1: Single <h1> ----------
describe('P1-1: single <h1> in index.html', () => {
  test('exactly one <h1> element exists', () => {
    const h1Matches = INDEX_HTML.match(/<h1[\s>]/g) || [];
    assert.equal(h1Matches.length, 1, `Expected 1 <h1>, found ${h1Matches.length}`);
  });

  test('the single <h1> is the sideline verdict title', () => {
    const m = INDEX_HTML.match(/<h1[^>]*id="verdict-title"/);
    assert.ok(m, 'The single <h1> should be the sideline verdict title');
  });

  test('panel headers use <h2 class="panel-title"> not <h1>', () => {
    const h1InPanelHeader = INDEX_HTML.match(/<div class="panel-header">[\s\S]*?<h1/g);
    assert.ok(!h1InPanelHeader, 'No <h1> should appear inside panel-header blocks');
    const panelTitles = INDEX_HTML.match(/<h2 class="panel-title">/g) || [];
    assert.equal(panelTitles.length, 7, `Expected 7 panel-title <h2> elements, found ${panelTitles.length}`);
  });

  test('CSS preserves visual sizing via .panel-title class', () => {
    assert.ok(STYLES_CSS.includes('.panel-header .panel-title'), 'CSS should target .panel-header .panel-title');
    assert.ok(!STYLES_CSS.includes('.panel-header h1'), 'CSS should not target .panel-header h1');
  });
});

// ---------- P1-2/3/4 & P2-1: Service Worker ----------
describe('Service Worker (sw.js) lifecycle', () => {
  test('cache name is loadpulse-v24', () => {
    assert.ok(SW_JS.includes("'loadpulse-v24'"), 'sw.js should use loadpulse-v24 cache');
    assert.ok(!SW_JS.includes("'loadpulse-v20'"), 'sw.js should not reference loadpulse-v20');
  });

  test('version.js exports v23 constants', () => {
    assert.ok(VERSION_JS.includes("'24.0.0'"), 'version.js should export 24.0.0');
    assert.ok(VERSION_JS.includes("'v24'"), 'version.js should export v22 label');
    assert.ok(VERSION_JS.includes("'loadpulse-v24'"), 'version.js should export loadpulse-v24 cache name');
  });

  test('skipWaiting is chained inside install waitUntil', () => {
    const installBlock = SW_JS.match(/addEventListener\('install'[\s\S]*?\}\);/);
    assert.ok(installBlock, 'install listener not found');
    const block = installBlock[0];
    // skipWaiting must appear inside the waitUntil promise chain (after .then()
    assert.ok(block.includes('.then(() => self.skipWaiting())'), 'skipWaiting should be chained via .then() inside waitUntil');
    // skipWaiting must NOT appear as a bare synchronous call outside waitUntil
    const afterWaitUntil = block.replace(/event\.waitUntil\([\s\S]*?\);/, '');
    assert.ok(!afterWaitUntil.includes('skipWaiting'), 'skipWaiting should not be called synchronously outside waitUntil');
  });

  test('clients.claim is chained inside activate waitUntil', () => {
    const activateBlock = SW_JS.match(/addEventListener\('activate'[\s\S]*?\}\);/);
    assert.ok(activateBlock, 'activate listener not found');
    const block = activateBlock[0];
    assert.ok(block.includes('.then(() => self.clients.claim())'), 'clients.claim should be chained via .then() inside waitUntil');
    const afterWaitUntil = block.replace(/event\.waitUntil\([\s\S]*?\);/, '');
    assert.ok(!afterWaitUntil.includes('clients.claim'), 'clients.claim should not be called synchronously outside waitUntil');
  });

  test('all cache.match calls use ignoreSearch and are scoped to caches.open', () => {
    // No origin-wide caches.match()
    assert.ok(!SW_JS.includes('caches.match('), 'sw.js must not use origin-wide caches.match()');
    // All cache.match calls must include ignoreSearch
    const matchCalls = SW_JS.match(/cache\.match\([^)]*\)/g) || [];
    assert.ok(matchCalls.length > 0, 'Expected at least one cache.match call');
    for (const call of matchCalls) {
      assert.ok(call.includes('ignoreSearch: true'), `cache.match call missing ignoreSearch: ${call}`);
    }
  });

  test('cache.put is awaited (returned inside respondWith chain)', () => {
    // cache.put must be returned, not fire-and-forget
    assert.ok(SW_JS.includes('return cache.put('), 'cache.put should be returned (awaited)');
    // No bare fire-and-forget cache.put (statement without return)
    const lines = SW_JS.split('\n');
    for (const line of lines) {
      if (line.includes('cache.put(') && !line.includes('return cache.put(')) {
        assert.fail(`Fire-and-forget cache.put found: ${line.trim()}`);
      }
    }
  });

  test('cleanup is scoped to loadpulse- prefix', () => {
    assert.ok(SW_JS.includes("'loadpulse-'"), 'sw.js should define loadpulse- prefix');
    assert.ok(SW_JS.includes('startsWith(CACHE_PREFIX)'), 'cleanup should filter by prefix');
  });

  test('offline fallback is navigation-only', () => {
    assert.ok(SW_JS.includes("event.request.mode === 'navigate'"), 'offline fallback should check navigate mode');
  });
});

// ---------- P1-5: Interactive control border contrast (WCAG 1.4.11 >= 3.0:1) ----------
describe('P1-5: border contrast meets WCAG 1.4.11 (>= 3.0:1)', () => {
  test('light theme --border passes 3.0:1 against all adjacent surfaces', () => {
    const border = extractVar(STYLES_CSS, 'border', 'light');
    const bg = extractVar(STYLES_CSS, 'bg', 'light');
    const bgElevated = extractVar(STYLES_CSS, 'bg-elevated', 'light');
    const bgSubtle = extractVar(STYLES_CSS, 'bg-subtle', 'light');
    assert.ok(border && bg && bgElevated && bgSubtle, 'Could not extract light theme variables');
    const cBg = contrastRatio(border, bg);
    const cElev = contrastRatio(border, bgElevated);
    const cSub = contrastRatio(border, bgSubtle);
    assert.ok(cBg >= 3.0, `light --border vs --bg: ${cBg.toFixed(2)} < 3.0`);
    assert.ok(cElev >= 3.0, `light --border vs --bg-elevated: ${cElev.toFixed(2)} < 3.0`);
    assert.ok(cSub >= 3.0, `light --border vs --bg-subtle: ${cSub.toFixed(2)} < 3.0`);
  });

  test('dark theme --border passes 3.0:1 against all adjacent surfaces', () => {
    const border = extractVar(STYLES_CSS, 'border', 'dark');
    const bg = extractVar(STYLES_CSS, 'bg', 'dark');
    const bgElevated = extractVar(STYLES_CSS, 'bg-elevated', 'dark');
    const bgSubtle = extractVar(STYLES_CSS, 'bg-subtle', 'dark');
    assert.ok(border && bg && bgElevated && bgSubtle, 'Could not extract dark theme variables');
    const cBg = contrastRatio(border, bg);
    const cElev = contrastRatio(border, bgElevated);
    const cSub = contrastRatio(border, bgSubtle);
    assert.ok(cBg >= 3.0, `dark --border vs --bg: ${cBg.toFixed(2)} < 3.0`);
    assert.ok(cElev >= 3.0, `dark --border vs --bg-elevated: ${cElev.toFixed(2)} < 3.0`);
    assert.ok(cSub >= 3.0, `dark --border vs --bg-subtle: ${cSub.toFixed(2)} < 3.0`);
  });

  test('text contrast still passes WCAG AA (>= 4.5:1) after border change', () => {
    for (const theme of ['light', 'dark']) {
      const text = extractVar(STYLES_CSS, 'text', theme);
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      const c = contrastRatio(text, bg);
      assert.ok(c >= 4.5, `${theme} --text vs --bg: ${c.toFixed(2)} < 4.5`);
    }
  });
});

// ---------- P3-1: Copy Share Link .copied confirmation state (v17+) ----------
describe('P3-1: .copied state meets WCAG AA in both themes', () => {
  test('light theme .copied text contrast >= 4.5:1', () => {
    const bg = extractVar(STYLES_CSS, 'copied-bg', 'light');
    const text = extractVar(STYLES_CSS, 'copied-text', 'light');
    assert.ok(bg && text, 'Could not extract light .copied variables');
    const c = contrastRatio(text, bg);
    assert.ok(c >= 4.5, `light .copied text vs bg: ${c.toFixed(2)} < 4.5`);
  });

  test('dark theme .copied text contrast >= 4.5:1', () => {
    const bg = extractVar(STYLES_CSS, 'copied-bg', 'dark');
    const text = extractVar(STYLES_CSS, 'copied-text', 'dark');
    assert.ok(bg && text, 'Could not extract dark .copied variables');
    const c = contrastRatio(text, bg);
    assert.ok(c >= 4.5, `dark .copied text vs bg: ${c.toFixed(2)} < 4.5`);
  });

  test('.copied border meets WCAG 1.4.11 (>= 3.0:1) against page surfaces in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const border = extractVar(STYLES_CSS, 'copied-border', theme);
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      const bgElevated = extractVar(STYLES_CSS, 'bg-elevated', theme);
      assert.ok(border && bg && bgElevated, `Could not extract ${theme} .copied border variables`);
      const cBg = contrastRatio(border, bg);
      const cElev = contrastRatio(border, bgElevated);
      assert.ok(cBg >= 3.0, `${theme} .copied border vs --bg: ${cBg.toFixed(2)} < 3.0`);
      assert.ok(cElev >= 3.0, `${theme} .copied border vs --bg-elevated: ${cElev.toFixed(2)} < 3.0`);
    }
  });

  test('styles.css defines a .btn.copied rule using the copied variables', () => {
    assert.ok(STYLES_CSS.includes('.btn.copied'), 'missing .btn.copied rule');
    assert.ok(STYLES_CSS.includes('var(--copied-bg)'), 'missing --copied-bg usage');
    assert.ok(STYLES_CSS.includes('var(--copied-text)'), 'missing --copied-text usage');
  });
});
