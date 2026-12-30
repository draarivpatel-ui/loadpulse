import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');
const ROSTER_TRIAGE_JS = readFileSync(join(ROOT, 'js/engine/roster-triage.js'), 'utf8');

// ============================================================
// (a) SW version bump to loadpulse-v34
// ============================================================

describe('v23 regression: SW cache version loadpulse-v34', () => {
  test('sw.js CACHE_NAME is loadpulse-v34', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v34'"), 'sw.js must use loadpulse-v34');
    assert.ok(!SW_JS.includes("'loadpulse-v22'"), 'sw.js must not reference loadpulse-v22');
    assert.ok(!SW_JS.includes("'loadpulse-v21'"), 'sw.js must not reference loadpulse-v21');
  });

  test('sw.js precaches js/engine/roster-triage.js', () => {
    assert.ok(
      SW_JS.includes("'js/engine/roster-triage.js'"),
      'sw.js must precache the new roster-triage module'
    );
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
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v34'"), 'version.js must export loadpulse-v34');
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '33.0.0');
  });
});

// ============================================================
// (b) Roster Triage tab and panel in index.html
// ============================================================

describe('v23 regression: Roster Triage tab and panel markup', () => {
  test('index.html has a Roster Triage tab button', () => {
    assert.ok(
      INDEX_HTML.includes('data-tab="roster"'),
      'index.html must have a tab with data-tab="roster"'
    );
    assert.ok(
      INDEX_HTML.includes('id="tab-roster"'),
      'index.html must have a tab with id="tab-roster"'
    );
  });

  test('index.html has a roster panel section', () => {
    assert.ok(
      INDEX_HTML.includes('id="panel-roster"'),
      'index.html must have a panel with id="panel-roster"'
    );
    assert.ok(
      INDEX_HTML.includes('aria-labelledby="tab-roster"'),
      'roster panel must be labelled by tab-roster'
    );
  });

  test('index.html roster panel has summary stats container', () => {
    assert.ok(
      INDEX_HTML.includes('id="roster-summary-stats"'),
      'roster panel must have roster-summary-stats container'
    );
  });

  test('index.html roster panel has triage table container', () => {
    assert.ok(
      INDEX_HTML.includes('id="roster-triage-table"'),
      'roster panel must have roster-triage-table container'
    );
  });

  test('index.html roster panel has CSV export button', () => {
    assert.ok(
      INDEX_HTML.includes('id="roster-export-csv"'),
      'roster panel must have roster-export-csv button'
    );
  });

  test('roster panel title uses h2.panel-title not h1', () => {
    const panelMatch = INDEX_HTML.match(/<section id="panel-roster"[\s\S]*?<\/section>/);
    assert.ok(panelMatch, 'panel-roster section not found');
    const panelHtml = panelMatch[0];
    assert.ok(
      panelHtml.includes('<h2 class="panel-title">'),
      'roster panel must use h2.panel-title'
    );
    assert.ok(
      !panelHtml.includes('<h1'),
      'roster panel must not contain h1'
    );
  });
});

// ============================================================
// (c) main.js wiring for roster triage
// ============================================================

describe('v23 regression: main.js roster triage wiring', () => {
  test('main.js imports from roster-triage module', () => {
    assert.ok(
      MAIN_JS.includes("from './engine/roster-triage.js'"),
      'main.js must import from engine/roster-triage.js'
    );
  });

  test('main.js imports computeRosterTriage', () => {
    assert.ok(
      MAIN_JS.includes('computeRosterTriage'),
      'main.js must import computeRosterTriage'
    );
  });

  test('main.js imports buildRosterTriageCsv', () => {
    assert.ok(
      MAIN_JS.includes('buildRosterTriageCsv'),
      'main.js must import buildRosterTriageCsv'
    );
  });

  test('main.js renderCurrentTab has a roster case', () => {
    assert.ok(
      MAIN_JS.includes("case 'roster': renderRosterTriagePanel();"),
      'renderCurrentTab must dispatch roster tab'
    );
  });

  test('main.js defines renderRosterTriagePanel function', () => {
    assert.ok(
      MAIN_JS.includes('function renderRosterTriagePanel('),
      'main.js must define renderRosterTriagePanel()'
    );
  });

  test('main.js defines getRosterTriage function', () => {
    assert.ok(
      MAIN_JS.includes('function getRosterTriage('),
      'main.js must define getRosterTriage()'
    );
  });

  test('main.js defines handleRosterExportCSV function', () => {
    assert.ok(
      MAIN_JS.includes('function handleRosterExportCSV('),
      'main.js must define handleRosterExportCSV()'
    );
  });

  test('main.js wires the roster export button', () => {
    assert.ok(
      MAIN_JS.includes("$('roster-export-csv')"),
      'main.js must wire the roster-export-csv button'
    );
  });

  test('main.js roster rows are keyboard accessible (tabindex, keydown)', () => {
    const fnStart = MAIN_JS.indexOf('function renderRosterTriagePanel(');
    assert.ok(fnStart !== -1, 'renderRosterTriagePanel not found');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      fnBody.includes('tabindex="0"'),
      'roster rows must have tabindex="0"'
    );
    assert.ok(
      fnBody.includes("addEventListener('keydown'"),
      'roster rows must have keydown listener'
    );
    assert.ok(
      fnBody.includes("e.key === 'Enter'"),
      'roster rows must respond to Enter key'
    );
  });

  test('main.js roster rows use escapeHtml for athlete names', () => {
    const fnStart = MAIN_JS.indexOf('function renderRosterTriagePanel(');
    const fnEnd = MAIN_JS.indexOf('\nfunction ', fnStart + 1);
    const fnBody = MAIN_JS.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
    assert.ok(
      fnBody.includes('escapeHtml(r.name)'),
      'roster rows must escape athlete names'
    );
    assert.ok(
      fnBody.includes('escapeHtml(r.sport)'),
      'roster rows must escape athlete sport'
    );
    assert.ok(
      fnBody.includes('escapeHtml(r.id)'),
      'roster rows must escape athlete id'
    );
  });
});

// ============================================================
// (d) CSS for roster triage
// ============================================================

describe('v23 regression: roster triage CSS', () => {
  test('styles.css has .roster-triage-table rules', () => {
    assert.ok(
      STYLES_CSS.includes('.roster-triage-table'),
      'styles.css must have .roster-triage-table rules'
    );
  });

  test('styles.css has .roster-row cursor pointer', () => {
    assert.ok(
      STYLES_CSS.includes('.roster-row'),
      'styles.css must have .roster-row rules'
    );
  });

  test('styles.css has .roster-ceiling styling', () => {
    assert.ok(
      STYLES_CSS.includes('.roster-ceiling'),
      'styles.css must have .roster-ceiling rules'
    );
  });

  test('styles.css has .action-badge.unknown rule', () => {
    assert.ok(
      STYLES_CSS.includes('.action-badge.unknown'),
      'styles.css must have .action-badge.unknown rule'
    );
  });

  test('roster row focus-visible has outline for accessibility', () => {
    const rule = STYLES_CSS.match(/\.roster-triage-table\s+\.roster-row:focus-visible\s*\{([^}]+)\}/);
    assert.ok(rule, 'missing .roster-row:focus-visible rule');
    assert.ok(
      rule[1].includes('outline'),
      'roster-row:focus-visible must have outline'
    );
  });
});

// ============================================================
// (e) roster-triage.js engine module statics
// ============================================================

describe('v23 regression: roster-triage.js engine module', () => {
  test('module exports computeRosterTriage', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('export function computeRosterTriage'),
      'roster-triage.js must export computeRosterTriage'
    );
  });

  test('module exports computeRosterTriageRow', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('export function computeRosterTriageRow'),
      'roster-triage.js must export computeRosterTriageRow'
    );
  });

  test('module exports buildRosterTriageCsv', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('export function buildRosterTriageCsv'),
      'roster-triage.js must export buildRosterTriageCsv'
    );
  });

  test('module exports recentWeeklyAverage', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('export function recentWeeklyAverage'),
      'roster-triage.js must export recentWeeklyAverage'
    );
  });

  test('module exports ceilingViolationFlag', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('export function ceilingViolationFlag'),
      'roster-triage.js must export ceilingViolationFlag'
    );
  });

  test('module uses toCSV for OWASP-safe export', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes("import { toCSV } from './csv.js'"),
      'roster-triage.js must import toCSV from csv.js'
    );
  });

  test('module calls computeSafeDailyLoadCeiling with ruleBasedOnly: true', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes('ruleBasedOnly: true'),
      'roster-triage.js must pass ruleBasedOnly: true to computeSafeDailyLoadCeiling'
    );
  });

  test('module uses priorityScore from compare.js', () => {
    assert.ok(
      ROSTER_TRIAGE_JS.includes("import { priorityScore } from './compare.js'"),
      'roster-triage.js must import priorityScore from compare.js'
    );
  });

  test('module has zero Math.random calls', () => {
    assert.ok(
      !ROSTER_TRIAGE_JS.includes('Math.random'),
      'roster-triage.js must not use Math.random'
    );
  });

  test('module has zero external URLs', () => {
    assert.ok(
      !ROSTER_TRIAGE_JS.includes('http://') && !ROSTER_TRIAGE_JS.includes('https://'),
      'roster-triage.js must not contain external URLs'
    );
  });
});

// ============================================================
// (f) Zero diff in LICENSE and the Wilson CI module (v25 policy:
//     v25 intentionally modifies optimizer.js, triage.js,
//     roster-triage.js, injury-risk.js, compare.js, plus
//     js/data/real-runners-summary.js and scripts/build-real-runners.mjs
//     for the P1-4 matched-row benchmark rebuild)
// ============================================================

describe('v23 regression: zero diff in LICENSE', () => {
  test('git diff shows zero changes to LICENSE', () => {
    try {
      const diff = execSync(
        'git diff --stat HEAD -- LICENSE',
        { cwd: ROOT, encoding: 'utf8' }
      );
      assert.equal(diff.trim(), '', `LICENSE must have zero diff, got:\n${diff}`);
    } catch (e) {
      assert.equal(e.stdout ? e.stdout.trim() : '', '', 'LICENSE must have zero diff');
    }
  });

  test('git status shows only v31-allowed modifications (no LICENSE changes)', () => {
    const status = execSync('git status --porcelain js/engine/ js/data/ scripts/ LICENSE', { cwd: ROOT, encoding: 'utf8' });
    const allowedModified = new Set([
      // v31 shares one committed week and reports weekly alert counts.
      'js/engine/plan-session.js',
      'js/engine/evidence-pack.js',
      'js/engine/optimizer.js',
      'js/engine/triage.js',
      'js/engine/roster-triage.js',
      'js/engine/injury-risk.js',
      'js/engine/compare.js',
      'js/engine/ablation.js',
      'js/engine/csv.js',
      'js/engine/ewma.js',
      // v25 (P1-4): matched-row paired benchmark rebuild
      'js/data/real-runners-summary.js',
      'scripts/build-real-runners.mjs',
      // v26 (P1): event-days JSDoc comment fix
      'js/data/wilson.js',
      // v27: athlete-clustered bootstrap CIs for ACWR bands
      'js/data/cluster-bootstrap.js',
      // v29: P0-2 multiseed AUC fix and P1 CSV/EWMA fixes
      'js/data/multiseed-ablation.js',
      'scripts/run-multiseed-ablation.mjs',
    ]);
    const mustBeClean = new Set([
      'LICENSE',
    ]);
    const lines = status.split('\n').filter((l) => l.length > 0);
    for (const line of lines) {
      const code = line.slice(0, 2);
      const file = line.slice(3);
      if (mustBeClean.has(file)) {
        assert.fail(`${file} must be unmodified, got: ${line}`);
      }
      if (code === '??') {
        assert.ok(file.endsWith('.js'), `Only new .js modules may be added, got: ${line}`);
        continue;
      }
      assert.ok(allowedModified.has(file), `Unexpected modification outside the v31 allow-list, got: ${line}`);
    }
  });
});

// ============================================================
// (g) Zero em/en dashes in changed files
// ============================================================

describe('v23 regression: zero em/en dashes in source files', () => {
  const files = [
    ['index.html', INDEX_HTML],
    ['css/styles.css', STYLES_CSS],
    ['js/main.js', MAIN_JS],
    ['sw.js', SW_JS],
    ['js/version.js', VERSION_JS],
    ['js/engine/roster-triage.js', ROSTER_TRIAGE_JS],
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

// ============================================================
// (h) No personal details in new files
// ============================================================

describe('v23 regression: no personal details in new source files', () => {
  const files = [
    ['js/engine/roster-triage.js', ROSTER_TRIAGE_JS],
    ['tests/roster-triage.test.js', readFileSync(join(ROOT, 'tests/roster-triage.test.js'), 'utf8')],
  ];
  // Build forbidden strings from char codes to avoid self-matching
  const forbidden = [
    String.fromCharCode(103, 109, 97, 105, 108), // gmail
    String.fromCharCode(47, 85, 115, 101, 114, 115, 47), // /Users/
    String.fromCharCode(97, 97, 114, 105, 118, 112, 97, 116, 101, 108), // author handle
    String.fromCharCode(104, 111, 109, 101, 47), // home/
  ];
  for (const [name, content] of files) {
    for (const term of forbidden) {
      test(`${name} does not contain a forbidden personal detail`, () => {
        assert.ok(
          !content.toLowerCase().includes(term.toLowerCase()),
          `${name} contains a forbidden personal detail`
        );
      });
    }
  }
});
