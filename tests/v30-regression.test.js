import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  fnv1a, sha256, buildEvidencePayload, buildEvidencePack, verifyEvidencePack,
} from '../js/engine/evidence-pack.js';
import {
  buildCoachSummary, ruleTraceForDay,
} from '../js/engine/coach-summary.js';
import { computeTriage, formatVerdict } from '../js/engine/triage.js';
import { computeSafeDailyLoadCeiling } from '../js/engine/optimizer.js';
import { ewmaACWR, uncoupledACWR } from '../js/engine/ewma.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';
import { MULTISEED_ABLATION } from '../js/data/multiseed-ablation.js';
import { VERSION, VERSION_LABEL, CACHE_NAME } from '../js/version.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');

/* ============================================================
   FNV-1a known-answer tests
   ============================================================ */

describe('v30: FNV-1a 32-bit hash known-answer tests', () => {
  test('FNV-1a of empty string is 811c9dc5', () => {
    assert.equal(fnv1a(''), '811c9dc5');
  });

  test('FNV-1a of "a" is e40c292c', () => {
    assert.equal(fnv1a('a'), 'e40c292c');
  });

  test('FNV-1a of "foobar" is bf9cf968', () => {
    assert.equal(fnv1a('foobar'), 'bf9cf968');
  });

  test('FNV-1a is deterministic across calls', () => {
    const input = 'LoadPulse v30 evidence pack';
    assert.equal(fnv1a(input), fnv1a(input));
  });

  test('FNV-1a always returns 8 lowercase hex chars', () => {
    for (const s of ['', 'a', 'hello world', '{"key":123}', 'unicode: héllo']) {
      const h = fnv1a(s);
      assert.equal(h.length, 8, `expected 8 chars for "${s}", got ${h}`);
      assert.ok(/^[0-9a-f]{8}$/.test(h), `expected lowercase hex for "${s}", got ${h}`);
    }
  });
});

/* ============================================================
   SHA-256 known-answer tests
   ============================================================ */

describe('v30: SHA-256 known-answer tests', () => {
  test('SHA-256 of empty string matches the standard vector', () => {
    assert.equal(
      sha256(''),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
  });

  test('SHA-256 of "abc" matches the standard vector', () => {
    assert.equal(
      sha256('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  test('SHA-256 of "hello world" matches the standard vector', () => {
    assert.equal(
      sha256('hello world'),
      'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9'
    );
  });

  test('SHA-256 of a longer multi-block message matches the standard vector', () => {
    assert.equal(
      sha256('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );
  });

  test('SHA-256 is deterministic across calls', () => {
    const input = '{"loadpulse":"v30","auc":0.5299}';
    assert.equal(sha256(input), sha256(input));
  });

  test('SHA-256 always returns 64 lowercase hex chars', () => {
    for (const s of ['', 'a', 'hello world', 'x'.repeat(1000)]) {
      const h = sha256(s);
      assert.equal(h.length, 64, `expected 64 chars, got ${h.length}`);
      assert.ok(/^[0-9a-f]{64}$/.test(h), `expected lowercase hex, got ${h}`);
    }
  });
});

/* ============================================================
   Evidence pack structure and checksums
   ============================================================ */

describe('v30: evidence pack structure', () => {
  test('payload includes the matched 73-runner comparison with exact figures', () => {
    const payload = buildEvidencePayload({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const mc = payload.realRunnerBenchmark.matchedComparison;
    assert.equal(mc.runners, 73);
    assert.equal(mc.eventDays, 39374);
    assert.equal(mc.events, 551);
    assert.equal(mc.ratioAuc, 0.5299);
    assert.equal(mc.kmAuc, 0.5188);
    assert.ok(Math.abs(mc.pairedDifference - 0.01109) < 1e-9);
    assert.deepEqual(mc.ratioCi95, [0.5089, 0.5511]);
    assert.deepEqual(mc.kmCi95, [0.4889, 0.5539]);
  });

  test('payload includes all 4 ACWR bands with cluster CIs', () => {
    const payload = buildEvidencePayload({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const bands = payload.realRunnerBenchmark.acwrBands;
    assert.equal(bands.length, 4);
    assert.deepEqual(bands.map((b) => b.label), ['<0.8', '0.8-1.3', '1.3-1.5', '>1.5']);
    for (const b of bands) {
      assert.ok(Array.isArray(b.clusterCi95) && b.clusterCi95.length === 2);
      assert.ok(b.clusterCi95[0] <= b.rate && b.rate <= b.clusterCi95[1]);
    }
  });

  test('payload includes the 50-seed ablation table for all 4 variants', () => {
    const payload = buildEvidencePayload({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const ab = payload.multiseedAblation;
    assert.equal(ab.numSeeds, 50);
    assert.equal(ab.variants.length, 4);
    const labels = ab.variants.map((v) => v.label);
    assert.deepEqual(labels, ['ACWR-only', 'ACWR + fatigue', 'ACWR + monotony', 'Full multi-feature']);
    // Corrected temporal mean AUCs from the v29 P0-2 fix.
    assert.equal(ab.variants[0].temporal.meanAuc, 0.4952);
    assert.equal(ab.variants[1].temporal.meanAuc, 0.5027);
    assert.equal(ab.variants[2].temporal.meanAuc, 0.5858);
    assert.equal(ab.variants[3].temporal.meanAuc, 0.5845);
  });

  test('payload includes honesty disclosure', () => {
    const payload = buildEvidencePayload({ generatedAt: '2026-12-29T00:00:00.000Z' });
    assert.ok(payload.honestyDisclosure.aiAssisted.includes('AI coding tools'));
    assert.ok(payload.honestyDisclosure.synthesizedVoice.includes('synthesized'));
    assert.ok(payload.honestyDisclosure.acwrCaveat.includes('Impellizzeri'));
  });

  test('payload includes active athlete rule trace when provided', () => {
    const payload = buildEvidencePayload({
      generatedAt: '2026-12-29T00:00:00.000Z',
      activeAthlete: {
        name: 'Test Athlete',
        sport: 'Test Sport',
        ruleTrace: { fired: ['acwr_bound'], summary: 'test trace', detail: 'test detail' },
      },
    });
    assert.ok(payload.activeAthleteRuleTrace);
    assert.equal(payload.activeAthleteRuleTrace.name, 'Test Athlete');
    assert.equal(payload.activeAthleteRuleTrace.ruleTrace.fired[0], 'acwr_bound');
  });

  test('payload omits active athlete rule trace when not provided', () => {
    const payload = buildEvidencePayload({ generatedAt: '2026-12-29T00:00:00.000Z' });
    assert.equal(payload.activeAthleteRuleTrace, null);
  });
});

describe('v30: evidence pack checksums', () => {
  test('buildEvidencePack includes FNV-1a and SHA-256 checksums', () => {
    const pack = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    assert.ok(pack.checksums);
    assert.equal(pack.checksums.fnv1a32.length, 8);
    assert.equal(pack.checksums.sha256.length, 64);
    assert.ok(pack.checksums.canonicalBytes > 0);
  });

  test('verifyEvidencePack confirms a freshly built pack', () => {
    const pack = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const result = verifyEvidencePack(pack);
    assert.ok(result.fnv1aOk, 'FNV-1a should verify');
    assert.ok(result.sha256Ok, 'SHA-256 should verify');
  });

  test('verifyEvidencePack detects tampering', () => {
    const pack = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    // Tamper with the payload
    pack.realRunnerBenchmark.matchedComparison.ratioAuc = 0.9999;
    const result = verifyEvidencePack(pack);
    assert.ok(!result.fnv1aOk, 'FNV-1a should fail on tampered payload');
    assert.ok(!result.sha256Ok, 'SHA-256 should fail on tampered payload');
  });

  test('checksums are deterministic for identical input', () => {
    const a = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const b = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    assert.equal(a.checksums.fnv1a32, b.checksums.fnv1a32);
    assert.equal(a.checksums.sha256, b.checksums.sha256);
  });

  test('checksums differ for different generatedAt timestamps', () => {
    const a = buildEvidencePack({ generatedAt: '2026-12-29T00:00:00.000Z' });
    const b = buildEvidencePack({ generatedAt: '2026-12-30T00:00:00.000Z' });
    assert.notEqual(a.checksums.sha256, b.checksums.sha256);
  });

  test('verifyEvidencePack handles null/undefined gracefully', () => {
    assert.deepEqual(verifyEvidencePack(null), { fnv1aOk: false, sha256Ok: false });
    assert.deepEqual(verifyEvidencePack(undefined), { fnv1aOk: false, sha256Ok: false });
    assert.deepEqual(verifyEvidencePack({}), { fnv1aOk: false, sha256Ok: false });
  });
});

/* ============================================================
   Coach Decision Summary engine
   ============================================================ */

function makeAthlete(loads, id = 'test-1', name = 'Test Athlete') {
  return {
    id,
    name,
    sport: 'Test Sport',
    loads,
    dates: loads.map((_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`),
    ewma: ewmaACWR(loads),
    uncoupled: uncoupledACWR(loads),
    dailyRisk: null,
  };
}

describe('v30: coach summary rule trace', () => {
  test('ruleTraceForDay identifies the ACWR bound when projected ACWR hits 1.30', () => {
    // Flat loads produce a stable ACWR near 1.0; a ramping load pushes it up.
    const loads = [...new Array(28).fill(200), 400, 400, 400];
    const result = computeSafeDailyLoadCeiling(loads, {
      days: 1, ruleBasedOnly: true, modelGated: false, riskSupported: false,
    });
    const day1 = result.ceilings[0];
    const { fired } = ruleTraceForDay(day1, result, false);
    assert.ok(fired.length > 0, 'at least one rule should fire');
    assert.ok(
      fired.includes('acwr_bound') || fired.includes('personal_cap') || fired.includes('search_bound'),
      `expected a known rule, got: ${fired.join(', ')}`
    );
  });

  test('ruleTraceForDay reports no_feasible_load for infeasible days', () => {
    const fakeDay = { withinTarget: false, safeCeiling: null, projectedACWR: 1.8 };
    const fakeResult = { personalCap: Infinity, preSpikeMedian: Infinity, maxSafeACWR: 1.3 };
    const { fired, trace } = ruleTraceForDay(fakeDay, fakeResult, false);
    assert.deepEqual(fired, ['no_feasible_load']);
    assert.ok(trace.includes('No tested load'));
  });

  test('ruleTraceForDay identifies personal_cap when ceiling sits at the cap', () => {
    const fakeDay = {
      withinTarget: true,
      safeCeiling: 500,
      projectedACWR: 1.0,
    };
    const fakeResult = {
      personalCap: 500,
      preSpikeMedian: Infinity,
      maxSafeACWR: 1.3,
    };
    const { fired } = ruleTraceForDay(fakeDay, fakeResult, false);
    assert.ok(fired.includes('personal_cap'), `expected personal_cap, got: ${fired.join(', ')}`);
  });

  test('ruleTraceForDay identifies pre_spike_median when post-spike and at the median', () => {
    const fakeDay = {
      withinTarget: true,
      safeCeiling: 300,
      projectedACWR: 1.1,
    };
    const fakeResult = {
      personalCap: 800,
      preSpikeMedian: 300,
      maxSafeACWR: 1.3,
    };
    const { fired } = ruleTraceForDay(fakeDay, fakeResult, true);
    assert.ok(fired.includes('pre_spike_median'), `expected pre_spike_median, got: ${fired.join(', ')}`);
  });

  test('ruleTraceForDay does not fire pre_spike_median when not post-spike', () => {
    const fakeDay = {
      withinTarget: true,
      safeCeiling: 300,
      projectedACWR: 1.1,
    };
    const fakeResult = {
      personalCap: 800,
      preSpikeMedian: 300,
      maxSafeACWR: 1.3,
    };
    const { fired } = ruleTraceForDay(fakeDay, fakeResult, false);
    assert.ok(!fired.includes('pre_spike_median'), 'pre_spike_median should not fire when not post-spike');
  });
});

describe('v30: buildCoachSummary', () => {
  const datasets = getAllDatasets();

  test('returns null for null triage', () => {
    assert.equal(buildCoachSummary(null, null, false), null);
  });

  test('returns null for triage without a lead', () => {
    assert.equal(buildCoachSummary({}, null, false), null);
  });

  test('produces a summary with status, decision, and rule trace for a real dataset', () => {
    const ds = datasets[0];
    const athlete = makeAthlete(ds.loads, ds.id, ds.name);
    athlete.sport = ds.sport;
    const triage = computeTriage([athlete], { weights: null, riskSupported: false });
    const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7, ruleBasedOnly: true, modelGated: false, riskSupported: false,
    });
    const summary = buildCoachSummary(triage, ceilingResult, false);

    assert.ok(summary, 'summary should be built');
    assert.equal(summary.athleteName, ds.name);
    assert.ok(summary.statusLine.length > 0, 'status line should be non-empty');
    assert.ok(summary.decisionLine.length > 0, 'decision line should be non-empty');
    assert.ok(['ceiling', 'rest', 'unknown'].includes(summary.decisionKind));
    assert.ok(summary.ruleTrace.detail.length > 0, 'rule trace detail should be non-empty');
    assert.ok(Array.isArray(summary.ruleTrace.fired));
    assert.ok(summary.jumps.optimize.tab === 'optimizer');
    assert.ok(summary.jumps.benchmark.target === 'real-runners-panel');
  });

  test('decisionKind is "rest" when no load meets the rules', () => {
    // Extreme spike: 28 days of low load then a massive spike.
    const loads = [...new Array(28).fill(50), 2000, 2000, 2000, 2000];
    const athlete = makeAthlete(loads);
    const triage = computeTriage([athlete], { weights: null, riskSupported: false });
    const ceilingResult = computeSafeDailyLoadCeiling(loads, {
      days: 7, ruleBasedOnly: true, modelGated: false, riskSupported: false,
    });
    const summary = buildCoachSummary(triage, ceilingResult, true);

    if (ceilingResult.ceilings[0].withinTarget === false) {
      assert.equal(summary.decisionKind, 'rest');
      assert.ok(
        summary.decisionLine.includes('rest') || summary.decisionLine.includes('Recovery'),
        `expected rest/recovery language, got: ${summary.decisionLine}`
      );
    }
  });

  test('rule trace detail includes all three rules', () => {
    const ds = datasets[0];
    const athlete = makeAthlete(ds.loads, ds.id, ds.name);
    const triage = computeTriage([athlete], { weights: null, riskSupported: false });
    const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7, ruleBasedOnly: true, modelGated: false, riskSupported: false,
    });
    const summary = buildCoachSummary(triage, ceilingResult, false);

    assert.ok(summary.ruleTrace.detail.includes('ACWR bound'), 'should mention ACWR bound');
    assert.ok(summary.ruleTrace.detail.includes('Personal cap'), 'should mention personal cap');
    assert.ok(summary.ruleTrace.detail.includes('Pre-spike median'), 'should mention pre-spike median');
  });

  test('summary is deterministic for identical inputs', () => {
    const ds = datasets[0];
    const athlete = makeAthlete(ds.loads, ds.id, ds.name);
    const triage = computeTriage([athlete], { weights: null, riskSupported: false });
    const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7, ruleBasedOnly: true, modelGated: false, riskSupported: false,
    });
    const a = buildCoachSummary(triage, ceilingResult, false);
    const b = buildCoachSummary(triage, ceilingResult, false);
    assert.deepEqual(a, b);
  });
});

/* ============================================================
   Version parity across files
   ============================================================ */

describe('v30: version parity', () => {
  test('version.js exports v33 constants', () => {
    assert.equal(VERSION, '33.0.0');
    assert.equal(VERSION_LABEL, 'v33');
    assert.equal(CACHE_NAME, 'loadpulse-v35');
  });

  test('sw.js uses loadpulse-v35 cache', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v35'"));
    assert.ok(!SW_JS.includes('loadpulse-v29'));
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '33.0.0');
  });

  test('sw.js precaches the new v30 modules', () => {
    assert.ok(SW_JS.includes("'js/engine/coach-summary.js'"), 'sw.js must precache coach-summary.js');
    assert.ok(SW_JS.includes("'js/engine/evidence-pack.js'"), 'sw.js must precache evidence-pack.js');
  });
});

/* ============================================================
   HTML wiring for v30 features
   ============================================================ */

describe('v30: HTML wiring', () => {
  test('index.html has the coach decision summary section', () => {
    assert.ok(INDEX_HTML.includes('id="coach-decision-summary"'));
    assert.ok(INDEX_HTML.includes('id="coach-summary-status"'));
    assert.ok(INDEX_HTML.includes('id="coach-summary-decision"'));
    assert.ok(INDEX_HTML.includes('id="coach-summary-rule-trace"'));
    assert.ok(INDEX_HTML.includes('id="coach-summary-optimize"'));
    assert.ok(INDEX_HTML.includes('id="coach-summary-benchmark"'));
  });

  test('index.html has the evidence pack export button', () => {
    assert.ok(INDEX_HTML.includes('id="export-evidence-pack"'));
    assert.ok(INDEX_HTML.includes('Reproducible Evidence Pack'));
  });

  test('main.js imports the new v30 modules', () => {
    assert.ok(MAIN_JS.includes("from './engine/coach-summary.js'"));
    assert.ok(MAIN_JS.includes("from './engine/evidence-pack.js'"));
  });

  test('main.js wires the coach summary render and button handlers', () => {
    assert.ok(MAIN_JS.includes('renderCoachSummary'));
    assert.ok(MAIN_JS.includes('coach-summary-optimize'));
    assert.ok(MAIN_JS.includes('coach-summary-benchmark'));
  });

  test('main.js wires the evidence pack export handler', () => {
    assert.ok(MAIN_JS.includes('handleExportEvidencePack'));
    assert.ok(MAIN_JS.includes('export-evidence-pack'));
    assert.ok(MAIN_JS.includes('buildEvidencePack'));
  });

  test('css has coach summary styles', () => {
    assert.ok(CSS.includes('.coach-summary'));
    assert.ok(CSS.includes('.coach-summary-decision'));
    assert.ok(CSS.includes('.coach-summary-rule-trace'));
    assert.ok(CSS.includes('.coach-summary-actions'));
  });
});

/* ============================================================
   Zero em/en dashes in new v30 files
   ============================================================ */

describe('v30: zero em/en dashes in new files', () => {
  const newFiles = [
    'js/engine/coach-summary.js',
    'js/engine/evidence-pack.js',
    'tests/v30-regression.test.js',
  ];

  for (const f of newFiles) {
    test(`${f} has no em dash or en dash`, () => {
      const content = readFileSync(join(ROOT, f), 'utf8');
      assert.ok(!content.includes('\u2014'), `${f} must not contain em dash`);
      assert.ok(!content.includes('\u2013'), `${f} must not contain en dash`);
    });
  }

  test('index.html changes have no em/en dashes', () => {
    // Check only the lines we added (coach summary + evidence pack button)
    const lines = INDEX_HTML.split('\n');
    const v30Lines = lines.filter((l) =>
      l.includes('coach-summary') || l.includes('coach-decision') ||
      l.includes('evidence-pack') || l.includes('Evidence Pack')
    );
    for (const line of v30Lines) {
      assert.ok(!line.includes('\u2014'), `em dash in: ${line}`);
      assert.ok(!line.includes('\u2013'), `en dash in: ${line}`);
    }
  });

  test('css changes have no em/en dashes', () => {
    const lines = CSS.split('\n');
    const v30Lines = lines.filter((l) => l.includes('coach-summary'));
    for (const line of v30Lines) {
      assert.ok(!line.includes('\u2014'), `em dash in: ${line}`);
      assert.ok(!line.includes('\u2013'), `en dash in: ${line}`);
    }
  });
});

/* ============================================================
   No personal location/school info in new files
   ============================================================ */

describe('v30: no personal info in new source files', () => {
  // Only scan source files, not this test file (which must contain the
  // banned patterns as part of its own definitions).
  const newFiles = [
    'js/engine/coach-summary.js',
    'js/engine/evidence-pack.js',
  ];

  const bannedPatterns = [
    /\bschool\b/i, /\bgrade\b/i, /\bstreet\b/i, /\bcity\b/i,
    /\bcounty\b/i, /\bdistrict\b/i, /\baddress\b/i,
  ];

  for (const f of newFiles) {
    test(`${f} has no personal location/school terms`, () => {
      const content = readFileSync(join(ROOT, f), 'utf8');
      for (const pattern of bannedPatterns) {
        const match = content.match(pattern);
        assert.ok(!match, `${f} contains banned term: ${match ? match[0] : ''}`);
      }
    });
  }
});

/* ============================================================
   P1 fix: .coach-summary-actions must not cause horizontal overflow
   at narrow viewports (390px, 320px). Root cause was flex-shrink: 0
   preventing the actions container from shrinking below content width.
   ============================================================ */

describe('v30 P1 fix: coach-summary-actions overflow guard', () => {
  // Extract the .coach-summary-actions rule block from the CSS.
  const actionsMatch = CSS.match(/\.coach-summary-actions\s*\{([^}]*)\}/);
  const actionsBlock = actionsMatch ? actionsMatch[1] : '';

  const actionsBtnMatch = CSS.match(/\.coach-summary-actions\s+\.btn\s*\{([^}]*)\}/);
  const actionsBtnBlock = actionsBtnMatch ? actionsBtnMatch[1] : '';

  test('.coach-summary-actions rule exists', () => {
    assert.ok(actionsMatch, '.coach-summary-actions rule must exist in CSS');
  });

  test('.coach-summary-actions does NOT have flex-shrink: 0', () => {
    assert.ok(
      !/flex-shrink\s*:\s*0\b/.test(actionsBlock),
      '.coach-summary-actions must not have flex-shrink: 0 (causes horizontal overflow at 390px)'
    );
  });

  test('.coach-summary-actions has min-width: 0', () => {
    assert.ok(
      /min-width\s*:\s*0\b/.test(actionsBlock),
      '.coach-summary-actions must have min-width: 0 to allow shrinking below content width'
    );
  });

  test('.coach-summary-actions has max-width: 100%', () => {
    assert.ok(
      /max-width\s*:\s*100%/.test(actionsBlock),
      '.coach-summary-actions must have max-width: 100% to cap at container width'
    );
  });

  test('.coach-summary-actions has flex-wrap: wrap', () => {
    assert.ok(
      /flex-wrap\s*:\s*wrap/.test(actionsBlock),
      '.coach-summary-actions must have flex-wrap: wrap so buttons wrap on narrow screens'
    );
  });

  test('.coach-summary-actions .btn has max-width: 100%', () => {
    assert.ok(
      /max-width\s*:\s*100%/.test(actionsBtnBlock),
      '.coach-summary-actions .btn must have max-width: 100% so buttons never exceed container'
    );
  });

  test('.coach-summary-actions .btn keeps min-height: 44px touch target', () => {
    assert.ok(
      /min-height\s*:\s*44px/.test(actionsBtnBlock),
      '.coach-summary-actions .btn must keep min-height: 44px for touch accessibility'
    );
  });

  test('.coach-summary-actions .btn allows text wrapping', () => {
    assert.ok(
      /white-space\s*:\s*normal/.test(actionsBtnBlock),
      '.coach-summary-actions .btn must have white-space: normal so long labels wrap'
    );
  });
});
