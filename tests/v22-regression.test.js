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
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');

// ============================================================
// (a) P2-1: scrollTabBar() honors prefers-reduced-motion
// ============================================================

describe('v22 regression: scrollTabBar reduced-motion branch (P2-1)', () => {
  test('main.js defines scrollTabBar function', () => {
    assert.ok(MAIN_JS.includes('function scrollTabBar('), 'missing scrollTabBar()');
  });

  test('scrollTabBar branches on window.matchMedia for prefers-reduced-motion', () => {
    const fnStart = MAIN_JS.indexOf('function scrollTabBar(');
    assert.ok(fnStart !== -1, 'scrollTabBar not found');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      fnBody.includes("window.matchMedia"),
      'scrollTabBar must reference window.matchMedia'
    );
    assert.ok(
      fnBody.includes("'(prefers-reduced-motion: reduce)'"),
      'scrollTabBar must query (prefers-reduced-motion: reduce)'
    );
    assert.ok(
      fnBody.includes('.matches'),
      'scrollTabBar must check .matches on the media query result'
    );
  });

  test('scrollTabBar passes behavior: auto when reduced motion is preferred', () => {
    const fnStart = MAIN_JS.indexOf('function scrollTabBar(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      fnBody.includes("'auto'"),
      "scrollTabBar must pass 'auto' behavior for reduced motion"
    );
    assert.ok(
      fnBody.includes("'smooth'"),
      "scrollTabBar must still pass 'smooth' behavior when reduced motion is not preferred"
    );
  });

  test('scrollTabBar uses a ternary or conditional to select behavior', () => {
    const fnStart = MAIN_JS.indexOf('function scrollTabBar(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    // The behavior value must be conditionally selected, not hardcoded
    const behaviorMatch = fnBody.match(/behavior:\s*([^}]+)/);
    assert.ok(behaviorMatch, 'scrollTabBar must set behavior in scrollBy options');
    const behaviorExpr = behaviorMatch[1];
    assert.ok(
      behaviorExpr.includes('?') || behaviorExpr.includes('reduceMotion') || behaviorExpr.includes('reduce'),
      'behavior must be conditionally selected based on reduced-motion preference'
    );
  });

  test('scrollTabBar does not unconditionally pass behavior: smooth', () => {
    const fnStart = MAIN_JS.indexOf('function scrollTabBar(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      !fnBody.includes("behavior: 'smooth' }"),
      'scrollTabBar must not hardcode behavior: smooth unconditionally'
    );
  });
});

// ============================================================
// (b) P2-2: Fade masks offset inside 44px scroll button edges
// ============================================================

describe('v22 regression: fade mask offset inside button edges (P2-2)', () => {
  test('styles.css offsets ::before mask to left: 44px when can-scroll-left', () => {
    const rule = STYLES_CSS.match(/\.tab-bar-wrapper\.can-scroll-left::before\s*\{([^}]+)\}/);
    assert.ok(rule, 'missing .tab-bar-wrapper.can-scroll-left::before rule');
    assert.ok(
      rule[1].includes('left: 44px'),
      'can-scroll-left::before must set left: 44px to clear the prev button'
    );
    assert.ok(
      rule[1].includes('opacity: 1'),
      'can-scroll-left::before must set opacity: 1'
    );
  });

  test('styles.css offsets ::after mask to right: 44px when can-scroll-right', () => {
    const rule = STYLES_CSS.match(/\.tab-bar-wrapper\.can-scroll-right::after\s*\{([^}]+)\}/);
    assert.ok(rule, 'missing .tab-bar-wrapper.can-scroll-right::after rule');
    assert.ok(
      rule[1].includes('right: 44px'),
      'can-scroll-right::after must set right: 44px to clear the next button'
    );
    assert.ok(
      rule[1].includes('opacity: 1'),
      'can-scroll-right::after must set opacity: 1'
    );
  });

  test('base ::before and ::after masks remain at left: 0 / right: 0 (hidden by default)', () => {
    // Match the standalone rules (not the combined ::before,::after shared rule)
    const beforeRule = STYLES_CSS.match(/\.tab-bar-wrapper::before\s*\{\s*left:\s*0/);
    const afterRule = STYLES_CSS.match(/\.tab-bar-wrapper::after\s*\{\s*right:\s*0/);
    assert.ok(beforeRule, 'base ::before must default to left: 0');
    assert.ok(afterRule, 'base ::after must default to right: 0');
  });

  test('scroll buttons are 44px wide (matching the mask offset)', () => {
    const btnRule = STYLES_CSS.match(/\.tab-scroll-btn\s*\{([^}]+)\}/);
    assert.ok(btnRule, 'missing .tab-scroll-btn rule');
    assert.ok(btnRule[1].includes('width: 44px'), 'scroll buttons must be 44px wide');
  });

  test('fade masks do not overlap scroll buttons when both are visible', () => {
    // When can-scroll-left is set, prev button is visible (44px) and ::before shifts to left: 44px.
    // When can-scroll-right is set, next button is visible (44px) and ::after shifts to right: 44px.
    // This test verifies the CSS logic is coherent.
    const leftRule = STYLES_CSS.match(/\.tab-bar-wrapper\.can-scroll-left::before\s*\{([^}]+)\}/);
    const rightRule = STYLES_CSS.match(/\.tab-bar-wrapper\.can-scroll-right::after\s*\{([^}]+)\}/);
    assert.ok(leftRule && rightRule, 'both offset rules must exist');
    const leftOffset = leftRule[1].match(/left:\s*(\d+)px/);
    const rightOffset = rightRule[1].match(/right:\s*(\d+)px/);
    assert.ok(leftOffset, 'left offset must be in px');
    assert.ok(rightOffset, 'right offset must be in px');
    assert.equal(leftOffset[1], '44', 'left mask offset must equal button width (44px)');
    assert.equal(rightOffset[1], '44', 'right mask offset must equal button width (44px)');
  });
});

// ============================================================
// (c) SW version bump to loadpulse-v37
// ============================================================

describe('v22 regression: SW cache version loadpulse-v37', () => {
  test('sw.js CACHE_NAME is loadpulse-v37', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v37'"), 'sw.js must use loadpulse-v37');
    assert.ok(!SW_JS.includes("'loadpulse-v21'"), 'sw.js must not reference loadpulse-v21');
    assert.ok(!SW_JS.includes("'loadpulse-v20'"), 'sw.js must not reference loadpulse-v20');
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

  test('version.js exports v33 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '33.0.0'"), 'version.js must export 33.0.0');
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v33'"), 'version.js must export v33');
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v37'"), 'version.js must export loadpulse-v37');
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '33.0.0');
  });
});

// ============================================================
// (d) Zero em/en dashes in changed files
// ============================================================

describe('v22 regression: zero em/en dashes in source files', () => {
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

