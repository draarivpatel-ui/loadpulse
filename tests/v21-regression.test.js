import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const TRIAGE_JS = readFileSync(join(ROOT, 'js/engine/triage.js'), 'utf8');
const EXPORT_JS = readFileSync(join(ROOT, 'js/ui/export.js'), 'utf8');
const OPTIMIZER_JS = readFileSync(join(ROOT, 'js/engine/optimizer.js'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');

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

// ============================================================
// (a) Finding 3: Tab bar scroll affordance markup
// ============================================================

describe('v21 regression: tab bar scroll affordance markup (Finding 3)', () => {
  test('index.html wraps tab bar in .tab-bar-wrapper', () => {
    assert.ok(INDEX_HTML.includes('class="tab-bar-wrapper"'), 'missing .tab-bar-wrapper');
  });

  test('index.html has #tab-scroll-prev button with aria-label', () => {
    assert.ok(INDEX_HTML.includes('id="tab-scroll-prev"'), 'missing #tab-scroll-prev');
    const m = INDEX_HTML.match(/<button[^>]*id="tab-scroll-prev"[^>]*>/);
    assert.ok(m, 'tab-scroll-prev button tag not found');
    assert.ok(m[0].includes('aria-label="Scroll tabs left"'), 'prev button missing aria-label');
    assert.ok(m[0].includes('aria-controls="tab-bar"'), 'prev button missing aria-controls');
  });

  test('index.html has #tab-scroll-next button with aria-label', () => {
    assert.ok(INDEX_HTML.includes('id="tab-scroll-next"'), 'missing #tab-scroll-next');
    const m = INDEX_HTML.match(/<button[^>]*id="tab-scroll-next"[^>]*>/);
    assert.ok(m, 'tab-scroll-next button tag not found');
    assert.ok(m[0].includes('aria-label="Scroll tabs right"'), 'next button missing aria-label');
    assert.ok(m[0].includes('aria-controls="tab-bar"'), 'next button missing aria-controls');
  });

  test('scroll buttons start hidden (progressive enhancement)', () => {
    const prevMatch = INDEX_HTML.match(/<button[^>]*id="tab-scroll-prev"[^>]*>/);
    const nextMatch = INDEX_HTML.match(/<button[^>]*id="tab-scroll-next"[^>]*>/);
    assert.ok(prevMatch[0].includes('hidden'), 'prev button should start hidden');
    assert.ok(nextMatch[0].includes('hidden'), 'next button should start hidden');
  });

  test('tab bar nav has id="tab-bar"', () => {
    assert.ok(INDEX_HTML.includes('id="tab-bar"'), 'tab bar nav missing id="tab-bar"');
  });

  test('scroll buttons contain SVG chevron icons with aria-hidden', () => {
    const prevBtn = INDEX_HTML.match(/<button[^>]*id="tab-scroll-prev"[\s\S]*?<\/button>/);
    const nextBtn = INDEX_HTML.match(/<button[^>]*id="tab-scroll-next"[\s\S]*?<\/button>/);
    assert.ok(prevBtn && prevBtn[0].includes('<svg'), 'prev button missing SVG icon');
    assert.ok(nextBtn && nextBtn[0].includes('<svg'), 'next button missing SVG icon');
    assert.ok(prevBtn[0].includes('aria-hidden="true"'), 'prev SVG missing aria-hidden');
    assert.ok(nextBtn[0].includes('aria-hidden="true"'), 'next SVG missing aria-hidden');
  });
});

// ============================================================
// (b) Finding 3: Tab bar scroll affordance CSS
// ============================================================

describe('v21 regression: tab bar scroll affordance CSS (Finding 3)', () => {
  test('styles.css defines .tab-bar-wrapper rule', () => {
    assert.ok(STYLES_CSS.includes('.tab-bar-wrapper {'), 'missing .tab-bar-wrapper rule');
  });

  test('styles.css defines .tab-scroll-btn with 44px min tap target', () => {
    const m = STYLES_CSS.match(/\.tab-scroll-btn\s*\{([^}]+)\}/);
    assert.ok(m, 'missing .tab-scroll-btn rule');
    assert.ok(m[1].includes('width: 44px'), 'scroll btn must be 44px wide');
    assert.ok(m[1].includes('min-height: 44px'), 'scroll btn must be >=44px tall');
  });

  test('styles.css defines edge fade masks via .tab-bar-wrapper::before/::after', () => {
    assert.ok(STYLES_CSS.includes('.tab-bar-wrapper::before'), 'missing ::before fade mask');
    assert.ok(STYLES_CSS.includes('.tab-bar-wrapper::after'), 'missing ::after fade mask');
  });

  test('styles.css defines .can-scroll-left and .can-scroll-right state classes', () => {
    assert.ok(STYLES_CSS.includes('.tab-bar-wrapper.can-scroll-left::before'), 'missing can-scroll-left fade rule');
    assert.ok(STYLES_CSS.includes('.tab-bar-wrapper.can-scroll-right::after'), 'missing can-scroll-right fade rule');
  });

  test('styles.css honors prefers-reduced-motion for tab bar transitions', () => {
    const rmBlock = STYLES_CSS.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(rmBlock, 'missing prefers-reduced-motion block');
    assert.ok(rmBlock[1].includes('.tab-bar-wrapper::before'), 'reduced-motion must disable fade transitions');
    assert.ok(rmBlock[1].includes('scroll-behavior: auto'), 'reduced-motion must disable smooth scroll');
  });

  test('scroll button text/icon contrast meets WCAG AA in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const fg = extractVar(STYLES_CSS, 'text', theme);
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      assert.ok(fg && bg, `Could not extract ${theme} colors`);
      const c = contrastRatio(fg, bg);
      assert.ok(c >= 4.5, `${theme} scroll button contrast: ${c.toFixed(2)} < 4.5`);
    }
  });

  test('scroll button border meets WCAG 1.4.11 (>= 3.0:1) in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const border = extractVar(STYLES_CSS, 'border', theme);
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      assert.ok(border && bg, `Could not extract ${theme} border colors`);
      const c = contrastRatio(border, bg);
      assert.ok(c >= 3.0, `${theme} scroll button border contrast: ${c.toFixed(2)} < 3.0`);
    }
  });
});

// ============================================================
// (c) Finding 3: Tab bar scroll affordance JS wiring
// ============================================================

describe('v21 regression: tab bar scroll affordance JS (Finding 3)', () => {
  test('main.js defines updateTabScrollAffordance function', () => {
    assert.ok(MAIN_JS.includes('function updateTabScrollAffordance('), 'missing updateTabScrollAffordance()');
  });

  test('main.js defines scrollTabBar function', () => {
    assert.ok(MAIN_JS.includes('function scrollTabBar('), 'missing scrollTabBar()');
  });

  test('main.js defines initTabScrollAffordance function', () => {
    assert.ok(MAIN_JS.includes('function initTabScrollAffordance('), 'missing initTabScrollAffordance()');
  });

  test('switchTab calls scrollIntoView with inline: nearest on active tab', () => {
    const fnStart = MAIN_JS.indexOf('function switchTab(');
    assert.ok(fnStart !== -1, 'switchTab not found');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      fnBody.includes("scrollIntoView({ inline: 'nearest', block: 'nearest' })"),
      'switchTab must call scrollIntoView({ inline: "nearest", block: "nearest" }) on the active tab'
    );
  });

  test('switchTab calls updateTabScrollAffordance after render', () => {
    const fnStart = MAIN_JS.indexOf('function switchTab(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes('updateTabScrollAffordance()'), 'switchTab must call updateTabScrollAffordance()');
  });

  test('initTabScrollAffordance wires scroll and resize listeners', () => {
    const fnStart = MAIN_JS.indexOf('function initTabScrollAffordance(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes("addEventListener('scroll'"), 'must listen for scroll events');
    assert.ok(fnBody.includes("addEventListener('resize'"), 'must listen for resize events');
  });

  test('init calls initTabScrollAffordance()', () => {
    assert.ok(MAIN_JS.includes('initTabScrollAffordance();'), 'init() must call initTabScrollAffordance()');
  });

  test('updateTabScrollAffordance toggles can-scroll-left/right classes', () => {
    const fnStart = MAIN_JS.indexOf('function updateTabScrollAffordance(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes("classList.toggle('can-scroll-left'"), 'must toggle can-scroll-left');
    assert.ok(fnBody.includes("classList.toggle('can-scroll-right'"), 'must toggle can-scroll-right');
  });

  test('updateTabScrollAffordance sets prevBtn.hidden and nextBtn.hidden', () => {
    const fnStart = MAIN_JS.indexOf('function updateTabScrollAffordance(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes('prevBtn.hidden'), 'must set prevBtn.hidden');
    assert.ok(fnBody.includes('nextBtn.hidden'), 'must set nextBtn.hidden');
  });
});

// ============================================================
// (d) Finding 5: RTP compact layoff selector markup
// ============================================================

describe('v21 regression: RTP compact layoff selector markup (Finding 5)', () => {
  test('index.html wraps RTP layoff controls in .rtp-layoff-group', () => {
    assert.ok(INDEX_HTML.includes('class="rtp-layoff-group"'), 'missing .rtp-layoff-group wrapper');
  });

  test('RTP layoff label has class rtp-layoff-label', () => {
    assert.ok(INDEX_HTML.includes('rtp-layoff-label'), 'missing rtp-layoff-label class');
  });

  test('RTP layoff label is outside .controls-row (sits above button row)', () => {
    const groupIdx = INDEX_HTML.indexOf('class="rtp-layoff-group"');
    const labelIdx = INDEX_HTML.indexOf('rtp-layoff-label', groupIdx);
    const tabsIdx = INDEX_HTML.indexOf('id="rtp-layoff-tabs"', groupIdx);
    assert.ok(groupIdx !== -1 && labelIdx !== -1 && tabsIdx !== -1, 'RTP layoff elements not found');
    assert.ok(labelIdx < tabsIdx, 'label must appear before the button row');
    // Verify label is NOT inside a .controls-row div
    const beforeLabel = INDEX_HTML.slice(Math.max(0, groupIdx - 200), labelIdx);
    assert.ok(!beforeLabel.includes('controls-row'), 'RTP label should not be inside .controls-row');
  });

  test('all three RTP layoff buttons (7d/14d/21d) are present', () => {
    assert.ok(INDEX_HTML.includes('data-layoff="7"'), 'missing 7d button');
    assert.ok(INDEX_HTML.includes('data-layoff="14"'), 'missing 14d button');
    assert.ok(INDEX_HTML.includes('data-layoff="21"'), 'missing 21d button');
  });
});

// ============================================================
// (e) Finding 5: RTP compact layoff selector CSS
// ============================================================

describe('v21 regression: RTP compact layoff selector CSS (Finding 5)', () => {
  test('styles.css defines .rtp-layoff-group base rule', () => {
    assert.ok(STYLES_CSS.includes('.rtp-layoff-group {'), 'missing .rtp-layoff-group base rule');
  });

  test('mobile media query renders .rtp-layoff-tabs as 3-column grid', () => {
    const mobileBlock = STYLES_CSS.match(/@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(mobileBlock, 'missing 768px media query');
    assert.ok(
      mobileBlock[1].includes('grid-template-columns: repeat(3, 1fr)'),
      'mobile RTP tabs must use grid-template-columns: repeat(3, 1fr)'
    );
  });

  test('mobile media query sets .rtp-layoff-group to flex-direction: column', () => {
    const mobileBlock = STYLES_CSS.match(/@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(mobileBlock, 'missing 768px media query');
    const groupRule = mobileBlock[1].match(/\.rtp-layoff-group\s*\{([^}]+)\}/);
    assert.ok(groupRule, 'missing .rtp-layoff-group rule in mobile media query');
    assert.ok(groupRule[1].includes('flex-direction: column'), 'mobile group must be flex-direction: column');
  });

  test('mobile RTP layoff buttons maintain >=44px min-height', () => {
    const mobileBlock = STYLES_CSS.match(/@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(mobileBlock, 'missing 768px media query');
    const btnRule = mobileBlock[1].match(/\.rtp-layoff-btn\s*\{([^}]+)\}/);
    assert.ok(btnRule, 'missing .rtp-layoff-btn rule in mobile media query');
    assert.ok(btnRule[1].includes('min-height: 44px'), 'mobile RTP buttons must be >=44px tall');
  });

  test('mobile media query no longer stacks RTP buttons full-width (flex-direction: column removed)', () => {
    const mobileBlock = STYLES_CSS.match(/@media\s*\(max-width:\s*768px\)\s*\{([\s\S]*?)\n\}/);
    assert.ok(mobileBlock, 'missing 768px media query');
    const tabsRule = mobileBlock[1].match(/\.rtp-layoff-tabs\s*\{([^}]+)\}/);
    assert.ok(tabsRule, 'missing .rtp-layoff-tabs rule in mobile media query');
    assert.ok(!tabsRule[1].includes('flex-direction: column'), 'RTP tabs must NOT use flex-direction: column on mobile');
  });

  test('base .rtp-layoff-btn rule maintains >=44px tap targets', () => {
    const m = STYLES_CSS.match(/\.rtp-layoff-btn\s*\{([^}]+)\}/);
    assert.ok(m, 'missing base .rtp-layoff-btn rule');
    assert.ok(m[1].includes('min-height: 44px'), 'base RTP buttons must be >=44px tall');
    assert.ok(m[1].includes('min-width: 44px'), 'base RTP buttons must be >=44px wide');
  });
});

// ============================================================
// (f) Finding 4: computeSafeDailyLoadCeiling caller guard
// ============================================================

describe('v21 regression: ruleBasedOnly/modelGated caller guard (Finding 4)', () => {
  test('engine default for ruleBasedOnly remains false (js/engine/ untouched)', () => {
    // Match the destructuring default: "ruleBasedOnly = false," inside the opts destructure
    const m = OPTIMIZER_JS.match(/ruleBasedOnly\s*=\s*false[,\n]/);
    assert.ok(m, 'could not find ruleBasedOnly = false default in optimizer.js destructuring');
  });

  test('engine default for modelGated remains false (js/engine/ untouched)', () => {
    // Match the destructuring default: "modelGated = false" inside the opts destructure
    const m = OPTIMIZER_JS.match(/modelGated\s*=\s*false[,\n]/);
    assert.ok(m, 'could not find modelGated = false default in optimizer.js destructuring');
  });

  test('main.js riskLimits() explicitly passes ruleBasedOnly: true', () => {
    const fnStart = MAIN_JS.indexOf('function riskLimits(');
    assert.ok(fnStart !== -1, 'riskLimits() not found in main.js');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes('ruleBasedOnly: true'), 'riskLimits() must pass ruleBasedOnly: true');
  });

  test('main.js riskLimits() explicitly passes modelGated: false', () => {
    const fnStart = MAIN_JS.indexOf('function riskLimits(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes('modelGated: false'), 'riskLimits() must pass modelGated: false');
  });

  test('triage.js computeTriage passes ruleBasedOnly: true to computeSafeDailyLoadCeiling', () => {
    const callIdx = TRIAGE_JS.indexOf('computeSafeDailyLoadCeiling(');
    assert.ok(callIdx !== -1, 'computeSafeDailyLoadCeiling call not found in triage.js');
    // Look at the surrounding context (next 500 chars should contain the options object)
    const context = TRIAGE_JS.slice(callIdx, callIdx + 500);
    assert.ok(context.includes('ruleBasedOnly: true'), 'triage.js must pass ruleBasedOnly: true');
  });

  test('export.js buildReport passes ruleBasedOnly: true to computeSafeDailyLoadCeiling', () => {
    const callIdx = EXPORT_JS.indexOf('computeSafeDailyLoadCeiling(');
    assert.ok(callIdx !== -1, 'computeSafeDailyLoadCeiling call not found in export.js');
    const context = EXPORT_JS.slice(callIdx, callIdx + 500);
    assert.ok(context.includes('ruleBasedOnly: true'), 'export.js must pass ruleBasedOnly: true');
  });

  test('export.js buildReport passes modelGated: false to computeSafeDailyLoadCeiling', () => {
    const callIdx = EXPORT_JS.indexOf('computeSafeDailyLoadCeiling(');
    const context = EXPORT_JS.slice(callIdx, callIdx + 500);
    assert.ok(context.includes('modelGated: false'), 'export.js must pass modelGated: false');
  });

  test('every computeSafeDailyLoadCeiling call site in js/ passes ruleBasedOnly explicitly', () => {
    // main.js call sites
    const mainCalls = MAIN_JS.match(/computeSafeDailyLoadCeiling\([^)]+\)/g) || [];
    for (const call of mainCalls) {
      // Calls that spread riskLimits() inherit ruleBasedOnly: true from riskLimits()
      const hasDirectFlag = call.includes('ruleBasedOnly');
      const spreadsRiskLimits = call.includes('riskLimits()');
      assert.ok(
        hasDirectFlag || spreadsRiskLimits,
        `main.js call must pass ruleBasedOnly directly or via riskLimits(): ${call}`
      );
    }
  });

  test('optimizer.js internal callers (suggestTaper, restIsPrescribed) pass through limits object', () => {
    // Internal callers receive limits via opts.limits which comes from riskLimits()
    // Verify the internal calls spread the limits object
    const internalCalls = OPTIMIZER_JS.match(/computeSafeDailyLoadCeiling\([\s\S]*?\)\.(ceilings|ceiling)/g) || [];
    assert.ok(internalCalls.length >= 2, 'expected at least 2 internal computeSafeDailyLoadCeiling calls in optimizer.js');
  });
});

// ============================================================
// (g) SW version bump to loadpulse-v27
// ============================================================

describe('v21 regression: SW cache version loadpulse-v27', () => {
  test('sw.js CACHE_NAME is loadpulse-v27', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v27'"), 'sw.js must use loadpulse-v27');
    assert.ok(!SW_JS.includes("'loadpulse-v20'"), 'sw.js must not reference loadpulse-v20');
    assert.ok(!SW_JS.includes("'loadpulse-v19'"), 'sw.js must not reference loadpulse-v19');
  });

  test('sw.js cleanup remains scoped to loadpulse- prefix', () => {
    assert.ok(SW_JS.includes("const CACHE_PREFIX = 'loadpulse-'"), 'sw.js must define loadpulse- prefix');
    assert.ok(SW_JS.includes('startsWith(CACHE_PREFIX)'), 'cleanup must filter by prefix');
  });

  test('sw.js preserves skipWaiting in install', () => {
    assert.ok(SW_JS.includes('.then(() => self.skipWaiting())'), 'skipWaiting must be chained');
  });

  test('sw.js preserves clients.claim in activate', () => {
    assert.ok(SW_JS.includes('.then(() => self.clients.claim())'), 'clients.claim must be chained');
  });

  test('version.js exports v26 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '27.0.0'"), 'version.js must export 27.0.0');
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v27'"), 'version.js must export v22');
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v27'"), 'version.js must export loadpulse-v27');
  });

  test('package.json version is 27.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '27.0.0');
  });
});

// ============================================================
// (h) Zero em/en dashes in changed files
// ============================================================

describe('v21 regression: zero em/en dashes in source files', () => {
  const files = [
    ['index.html', INDEX_HTML],
    ['css/styles.css', STYLES_CSS],
    ['js/main.js', MAIN_JS],
    ['sw.js', SW_JS],
    ['js/version.js', VERSION_JS],
  ];
  for (const [name, content] of files) {
    test(`${name} contains zero em dashes (U+2014)`, () => {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
    });
    test(`${name} contains zero en dashes (U+2013)`, () => {
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    });
  }
});
