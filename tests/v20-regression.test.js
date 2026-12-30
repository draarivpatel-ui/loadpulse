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
const DEVPOST = readFileSync(join(ROOT, 'DEVPOST_SUBMISSION_PACK.md'), 'utf8');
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
// (a) #optimizer-validation DOM order: directly after status strip,
//     before chart and day cards
// ============================================================

describe('v20 regression: #optimizer-validation DOM order', () => {
  test('#optimizer-validation directly follows #optimizer-status in index.html', () => {
    const statusIdx = INDEX_HTML.indexOf('id="optimizer-status"');
    const valIdx = INDEX_HTML.indexOf('id="optimizer-validation"');
    assert.ok(statusIdx !== -1, '#optimizer-status not found in index.html');
    assert.ok(valIdx !== -1, '#optimizer-validation not found in index.html');
    assert.ok(valIdx > statusIdx, '#optimizer-validation must come after #optimizer-status');
    // No other element with an id between them
    const between = INDEX_HTML.slice(statusIdx, valIdx);
    const idMatches = between.match(/id="[^"]+"/g) || [];
    // Only optimizer-status's own id should appear (the opening tag)
    assert.ok(
      idMatches.every((m) => m === 'id="optimizer-status"'),
      `#optimizer-validation must directly follow #optimizer-status, found between: ${idMatches.join(', ')}`
    );
  });

  test('#optimizer-validation appears before #optimizer-chart', () => {
    const valIdx = INDEX_HTML.indexOf('id="optimizer-validation"');
    const chartIdx = INDEX_HTML.indexOf('id="optimizer-chart"');
    assert.ok(valIdx !== -1 && chartIdx !== -1, 'Both elements must exist');
    assert.ok(valIdx < chartIdx, '#optimizer-validation must appear before #optimizer-chart');
  });

  test('#optimizer-validation appears before #optimizer-plan (day cards)', () => {
    const valIdx = INDEX_HTML.indexOf('id="optimizer-validation"');
    const planIdx = INDEX_HTML.indexOf('id="optimizer-plan"');
    assert.ok(valIdx !== -1 && planIdx !== -1, 'Both elements must exist');
    assert.ok(valIdx < planIdx, '#optimizer-validation must appear before #optimizer-plan day cards');
  });

  test('#optimizer-validation appears before #plan-loads', () => {
    const valIdx = INDEX_HTML.indexOf('id="optimizer-validation"');
    const loadsIdx = INDEX_HTML.indexOf('id="plan-loads"');
    assert.ok(valIdx !== -1 && loadsIdx !== -1, 'Both elements must exist');
    assert.ok(valIdx < loadsIdx, '#optimizer-validation must appear before #plan-loads');
  });

  test('#optimizer-validation appears before .optimizer-actions buttons', () => {
    const valIdx = INDEX_HTML.indexOf('id="optimizer-validation"');
    const actionsIdx = INDEX_HTML.indexOf('class="optimizer-actions"');
    assert.ok(valIdx !== -1 && actionsIdx !== -1, 'Both elements must exist');
    assert.ok(valIdx < actionsIdx, '#optimizer-validation must appear before .optimizer-actions');
  });
});

// ============================================================
// (b) Status strip surfaces violation counts honestly
// ============================================================

describe('v20 regression: status strip violation badge', () => {
  test('main.js defines a violationBadge helper function', () => {
    assert.ok(MAIN_JS.includes('function violationBadge('), 'main.js must define violationBadge()');
  });

  test('violationBadge returns a valid-state badge for zero violations', () => {
    assert.ok(MAIN_JS.includes('0 load-rule violations'), 'main.js must render "0 load-rule violations" for valid plans');
    assert.ok(MAIN_JS.includes('violation-badge valid'), 'main.js must use violation-badge valid class');
  });

  test('violationBadge returns an invalid-state badge with count for violations', () => {
    assert.ok(MAIN_JS.includes('violation-badge invalid'), 'main.js must use violation-badge invalid class');
    assert.ok(MAIN_JS.includes('load-rule violation'), 'main.js must render load-rule violation count');
  });

  test('updateOptimizerProjection computes validation before rendering status strip', () => {
    const fnStart = MAIN_JS.indexOf('function updateOptimizerProjection()');
    assert.ok(fnStart !== -1, 'updateOptimizerProjection not found');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    const valIdx = fnBody.indexOf('validatePlan(');
    const statusIdx = fnBody.indexOf("$('optimizer-status')");
    assert.ok(valIdx !== -1, 'validatePlan must be called in updateOptimizerProjection');
    assert.ok(statusIdx !== -1, 'optimizer-status must be referenced in updateOptimizerProjection');
    assert.ok(valIdx < statusIdx, 'validatePlan must be called BEFORE the status strip is rendered');
  });

  test('non-suggestion status strip includes violationBadge in innerHTML', () => {
    const fnStart = MAIN_JS.indexOf('function updateOptimizerProjection()');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(fnBody.includes('violationBadge(validation)'), 'Status strip innerHTML must include violationBadge(validation)');
  });

  test('renderTaperAdvice accepts validation parameter and includes violationBadge', () => {
    const fnStart = MAIN_JS.indexOf('function renderTaperAdvice(');
    assert.ok(fnStart !== -1, 'renderTaperAdvice not found');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(MAIN_JS.slice(fnStart, fnStart + 60).includes('validation'), 'renderTaperAdvice must accept a validation parameter');
    assert.ok(fnBody.includes('violationBadge(validation)'), 'renderTaperAdvice must include violationBadge(validation)');
  });

  test('renderTaperAdvice is called with validation from updateOptimizerProjection', () => {
    assert.ok(MAIN_JS.includes('renderTaperAdvice(state.plan.suggestion, validation)'), 'renderTaperAdvice must be called with validation');
  });
});

// ============================================================
// (c) DEVPOST tagline header char count matches actual tagline
// ============================================================

describe('v20 regression: DEVPOST tagline char count', () => {
  test('tagline header char count matches actual tagline length', () => {
    const match = DEVPOST.match(/## Short Tagline \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(match, 'Could not find short tagline section in DEVPOST');
    const claimedLen = parseInt(match[1], 10);
    const actualLen = match[2].length;
    assert.equal(claimedLen, actualLen, `Header claims ${claimedLen} chars but tagline is ${actualLen} chars`);
  });

  test('tagline is exactly 55 chars', () => {
    const match = DEVPOST.match(/## Short Tagline \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(match, 'Could not find short tagline section');
    assert.equal(match[2].length, 55, `Tagline must be 55 chars, got ${match[2].length}`);
    assert.equal(match[2], 'Zero-backend athlete workload and injury-risk workbench');
  });
});

// ============================================================
// (d) SW version is loadpulse-v34 (bumped from v20)
// ============================================================

describe('v20 regression: SW cache version loadpulse-v34', () => {
  test('sw.js CACHE_NAME is loadpulse-v34', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v34'"), 'sw.js must use loadpulse-v34');
    assert.ok(!SW_JS.includes("'loadpulse-v20'"), 'sw.js must not reference loadpulse-v20');
  });

  test('sw.js cleanup remains scoped to loadpulse- prefix', () => {
    assert.ok(SW_JS.includes("const CACHE_PREFIX = 'loadpulse-'"), 'sw.js must define loadpulse- prefix');
    assert.ok(SW_JS.includes('startsWith(CACHE_PREFIX)'), 'cleanup must filter by prefix');
  });

  test('version.js exports v33 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '33.0.0'"), 'version.js must export 33.0.0');
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v33'"), 'version.js must export v33');
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v34'"), 'version.js must export loadpulse-v34');
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '33.0.0');
  });
});

// ============================================================
// CSS: violation-badge styles exist and meet WCAG AA
// ============================================================

describe('v20 regression: violation-badge CSS and contrast', () => {
  test('styles.css defines .violation-badge base rule', () => {
    assert.ok(STYLES_CSS.includes('.violation-badge {'), 'missing .violation-badge base rule');
  });

  test('styles.css defines .violation-badge.valid rule', () => {
    assert.ok(STYLES_CSS.includes('.violation-badge.valid'), 'missing .violation-badge.valid rule');
  });

  test('styles.css defines .violation-badge.invalid rule', () => {
    assert.ok(STYLES_CSS.includes('.violation-badge.invalid'), 'missing .violation-badge.invalid rule');
  });

  test('violation-badge valid state meets WCAG AA text contrast in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const fg = extractVar(STYLES_CSS, 'sweet', theme);
      const bg = extractVar(STYLES_CSS, 'sweet-subtle', theme);
      assert.ok(fg && bg, `Could not extract ${theme} sweet colors`);
      const c = contrastRatio(fg, bg);
      assert.ok(c >= 4.5, `${theme} violation-badge.valid text contrast: ${c.toFixed(2)} < 4.5`);
    }
  });

  test('violation-badge invalid state meets WCAG AA text contrast in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const fg = extractVar(STYLES_CSS, 'danger', theme);
      const bg = extractVar(STYLES_CSS, 'danger-subtle', theme);
      assert.ok(fg && bg, `Could not extract ${theme} danger colors`);
      const c = contrastRatio(fg, bg);
      assert.ok(c >= 4.5, `${theme} violation-badge.invalid text contrast: ${c.toFixed(2)} < 4.5`);
    }
  });

  test('violation-badge border meets WCAG 1.4.11 (>= 3.0:1) in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const sweetBorder = extractVar(STYLES_CSS, 'sweet', theme);
      const sweetBg = extractVar(STYLES_CSS, 'sweet-subtle', theme);
      const dangerBorder = extractVar(STYLES_CSS, 'danger', theme);
      const dangerBg = extractVar(STYLES_CSS, 'danger-subtle', theme);
      const cSweet = contrastRatio(sweetBorder, sweetBg);
      const cDanger = contrastRatio(dangerBorder, dangerBg);
      assert.ok(cSweet >= 3.0, `${theme} valid badge border contrast: ${cSweet.toFixed(2)} < 3.0`);
      assert.ok(cDanger >= 3.0, `${theme} invalid badge border contrast: ${cDanger.toFixed(2)} < 3.0`);
    }
  });

  test('validation-box margin changed from margin-top to margin bottom (sits directly under status strip)', () => {
    assert.ok(STYLES_CSS.includes('margin: 0 0 16px 0;'), 'validation-box should use margin: 0 0 16px 0 (no top margin, sits flush under status strip)');
    assert.ok(!STYLES_CSS.match(/\.validation-box\s*\{[^}]*margin-top:\s*16px/), 'validation-box should not have margin-top: 16px');
  });
});
