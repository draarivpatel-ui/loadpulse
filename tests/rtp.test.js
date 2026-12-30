import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RTP_LAYOFFS, DEFAULT_LAYOFF, RTP_DAYS, HIGH_RISK_ACWR, CAUTION_ACWR,
  CHRONIC_RECOVERY_TARGET, RTP_PROTOCOLS, RTP_PROTOCOL_IDS, RTP_DISCLOSURE,
  generateRampLoads, buildRTPSimulation, computeRTPProjection,
  computeAllProtocols, buildRTPCsv,
} from '../js/rtp.js';
import { ewma, ewmaACWR, acwrZone, LAMBDA_ACUTE, LAMBDA_CHRONIC } from '../js/engine/ewma.js';
import { banister, readinessPercentile } from '../js/engine/banister.js';
import { injuryRisk } from '../js/engine/injury-risk.js';
import { parseCSV, toCSV } from '../js/engine/csv.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import { computeBaselineLoad } from '../js/taper.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const RTP_JS = readFileSync(join(ROOT, 'js/rtp.js'), 'utf8');
const RTP_CHART_JS = readFileSync(join(ROOT, 'js/charts/rtp-chart.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const PRINT_SHEET_JS = readFileSync(join(ROOT, 'js/ui/print-sheet.js'), 'utf8');

// Standard test history: 28 days of constant load
const CONST_LOADS = new Array(28).fill(500);
// Varied history
const VARIED_LOADS = [300, 450, 200, 500, 350, 400, 250, 600, 300, 450,
  200, 500, 350, 400, 250, 600, 300, 450, 200, 500,
  350, 400, 250, 600, 300, 450, 200, 500];
// Zero-load athlete
const ZERO_LOADS = new Array(28).fill(0);

// SHA-256 of every pre-existing js/engine/ file and LICENSE at the v18 base
// (commit 240b696). v19 must keep a 0 diff in all of them.
// v24 policy: these files must stay byte-identical to the v23 HEAD.
// v24 intentionally modifies js/engine/optimizer.js, triage.js,
// injury-risk.js, compare.js and roster-triage.js (Astra judge fixes), so
// they are no longer pinned here.
// v25 policy (P1-4): js/data/real-runners-summary.js and
// scripts/build-real-runners.mjs are intentionally rebuilt for the
// matched-row paired comparison, so they are no longer pinned here either.
// v26 policy (P1): js/data/wilson.js is intentionally modified for the
// event-days JSDoc comment fix, so it is no longer pinned here. LICENSE
// stays strictly intact.
// v29 policy (P0/P1/P2 Astra audit fixes): js/engine/ablation.js (P0-2
// shared AUC eligibility mask), js/engine/csv.js (P1-1 validation) and
// js/engine/ewma.js (P1-5 shared band classifier) are intentionally
// modified, so they are no longer pinned here.
const ENGINE_BASE_SHA256 = {
  'js/engine/banister.js': 'fa7f48fe0f68dc2f60bf76d78e140d7122f199b7ec67cb6e49591a7502862f98',
  'js/engine/datasets.js': 'e43d2096ed9ed746aea2eaae1640497b80d2f54426a73ad6f23d67adf282b6b3',
  // Pin the shared week and the v33 evidence pack with paired rate contrasts.
  'js/engine/plan-session.js': 'd7de5127a2a0f23440facb5caa1d0ffd6eabc4808bec86dacce748461dd9e620',
  'js/engine/evidence-pack.js': '4912bb2992544b752cd9c4c045d8aa36fb1c6228554c3723566c43b58f38c4f8',
  'LICENSE': '7c232d96fe3f7589c3b4830806743f1da9194ee0ea10ba34d8bab022e7052939',
};

function sha256File(relPath) {
  return createHash('sha256').update(readFileSync(join(ROOT, relPath))).digest('hex');
}

const ENGINE_FILE_KEYS = Object.keys(ENGINE_BASE_SHA256);

// ---------- WCAG contrast helpers (same formulas as tests/accessibility.test.js) ----------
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
// Constants and protocol definitions
// ============================================================

describe('rtp: constants and protocol definitions', () => {
  test('RTP_LAYOFFS is [7, 14, 21]', () => {
    assert.deepEqual(RTP_LAYOFFS, [7, 14, 21]);
  });

  test('DEFAULT_LAYOFF is 14', () => {
    assert.equal(DEFAULT_LAYOFF, 14);
  });

  test('RTP_DAYS is 28', () => {
    assert.equal(RTP_DAYS, 28);
  });

  test('thresholds match the engine zone boundaries', () => {
    assert.equal(HIGH_RISK_ACWR, 1.5);
    assert.equal(CAUTION_ACWR, 1.3);
    assert.equal(CHRONIC_RECOVERY_TARGET, 0.9);
  });

  test('three protocols are defined in order', () => {
    assert.deepEqual(RTP_PROTOCOL_IDS, ['conservative', 'standard', 'aggressive']);
  });

  test('protocol labels match spec', () => {
    assert.equal(RTP_PROTOCOLS.conservative.label, 'Conservative Ramp (+10%/wk)');
    assert.equal(RTP_PROTOCOLS.standard.label, 'Standard Ramp (+15%/wk)');
    assert.equal(RTP_PROTOCOLS.aggressive.label, 'Aggressive Ramp (+25%/wk)');
  });

  test('weekly rates match labels', () => {
    assert.equal(RTP_PROTOCOLS.conservative.weeklyRate, 0.10);
    assert.equal(RTP_PROTOCOLS.standard.weeklyRate, 0.15);
    assert.equal(RTP_PROTOCOLS.aggressive.weeklyRate, 0.25);
  });

  test('each protocol has id, label, shortLabel, description', () => {
    for (const id of RTP_PROTOCOL_IDS) {
      const p = RTP_PROTOCOLS[id];
      assert.equal(p.id, id);
      assert.ok(typeof p.label === 'string' && p.label.length > 0);
      assert.ok(typeof p.shortLabel === 'string' && p.shortLabel.length > 0);
      assert.ok(typeof p.description === 'string' && p.description.length > 0);
      assert.ok(p.startFraction > 0 && p.startFraction <= 1);
    }
  });

  test('RTP_DISCLOSURE references Lovdal 2021 CC0 and denies clinical clearance', () => {
    assert.ok(RTP_DISCLOSURE.includes('Lovdal'));
    assert.ok(RTP_DISCLOSURE.includes('CC0'));
    assert.ok(RTP_DISCLOSURE.includes('74 real competitive runners'));
    assert.ok(RTP_DISCLOSURE.includes('not clinical clearance'));
    assert.ok(RTP_DISCLOSURE.includes('personal cap'));
  });

  test('RTP_DISCLOSURE contains no em dash or en dash', () => {
    assert.ok(!RTP_DISCLOSURE.includes('\u2014'));
    assert.ok(!RTP_DISCLOSURE.includes('\u2013'));
  });
});

// ============================================================
// generateRampLoads
// ============================================================

describe('rtp: generateRampLoads', () => {
  test('returns 28 days', () => {
    for (const id of RTP_PROTOCOL_IDS) {
      assert.equal(generateRampLoads(500, id).length, 28);
    }
  });

  test('conservative ramp compounds +10% weekly from 50% of baseline', () => {
    const loads = generateRampLoads(500, 'conservative');
    // Week 1: 50% of 500 = 250
    for (let d = 0; d < 7; d++) assert.equal(loads[d], 250);
    // Week 2: 250 * 1.1 = 275
    for (let d = 7; d < 14; d++) assert.equal(loads[d], 275);
    // Week 3: 275 * 1.1 = 302.5
    for (let d = 14; d < 21; d++) assert.equal(loads[d], 302.5);
    // Week 4: 302.5 * 1.1 = 332.75 -> rounded to 332.8
    for (let d = 21; d < 28; d++) assert.equal(loads[d], 332.8);
  });

  test('aggressive ramp exceeds baseline by week 3', () => {
    const loads = generateRampLoads(500, 'aggressive');
    // startFraction 0.8 -> week1 400, week2 500, week3 625, week4 781.3 (781.25 rounds to 781.3)
    assert.equal(loads[0], 400);
    assert.equal(loads[7], 500);
    assert.equal(loads[14], 625);
    assert.ok(loads[21] > 500);
  });

  test('weekly loads are non-decreasing within a protocol', () => {
    for (const id of RTP_PROTOCOL_IDS) {
      const loads = generateRampLoads(500, id);
      for (let d = 1; d < loads.length; d++) {
        assert.ok(loads[d] >= loads[d - 1], `${id} day ${d + 1} decreased`);
      }
    }
  });

  test('faster protocols plan >= load than slower ones on every day', () => {
    const c = generateRampLoads(500, 'conservative');
    const s = generateRampLoads(500, 'standard');
    const a = generateRampLoads(500, 'aggressive');
    for (let d = 0; d < 28; d++) {
      assert.ok(c[d] <= s[d] && s[d] <= a[d], `day ${d + 1} ordering broken`);
    }
  });

  test('zero baseline produces zero loads', () => {
    for (const id of RTP_PROTOCOL_IDS) {
      assert.deepEqual(generateRampLoads(0, id), new Array(28).fill(0));
    }
  });

  test('unknown protocol throws', () => {
    assert.throws(() => generateRampLoads(500, 'nope'), /Unknown RTP protocol/);
  });
});

// ============================================================
// buildRTPSimulation
// ============================================================

describe('rtp: buildRTPSimulation', () => {
  test('appends layoff zeros then the ramp after the history', () => {
    const sim = buildRTPSimulation(CONST_LOADS, 'standard', 14);
    assert.equal(sim.allLoads.length, 28 + 14 + 28);
    assert.equal(sim.rampStartIndex, 28 + 14);
    for (let i = 28; i < 42; i++) assert.equal(sim.allLoads[i], 0);
    assert.deepEqual(sim.allLoads.slice(42), sim.rampLoads);
    assert.deepEqual(sim.allLoads.slice(0, 28), CONST_LOADS);
  });

  test('baseline matches computeBaselineLoad of the history', () => {
    const sim = buildRTPSimulation(VARIED_LOADS, 'conservative', 7);
    assert.equal(sim.baselineLoad, computeBaselineLoad(VARIED_LOADS));
  });

  test('invalid layoff durations throw', () => {
    for (const bad of [0, 6, 8, 13, 15, 20, 22, 28, -7]) {
      assert.throws(() => buildRTPSimulation(CONST_LOADS, 'standard', bad), /Layoff must be one of/);
    }
  });

  test('empty history still simulates (zero baseline)', () => {
    const sim = buildRTPSimulation([], 'standard', 7);
    assert.equal(sim.allLoads.length, 7 + 28);
    assert.equal(sim.baselineLoad, 0);
    assert.deepEqual(sim.rampLoads, new Array(28).fill(0));
  });
});

// ============================================================
// Layoff decay math
// ============================================================

describe('rtp: layoff chronic-load decay math', () => {
  test('chronic load at return matches closed-form EWMA decay for constant history', () => {
    // Constant history c keeps the chronic EWMA at c; L zero days then decay
    // it by exactly (1 - LAMBDA_CHRONIC)^L.
    for (const L of RTP_LAYOFFS) {
      const p = computeRTPProjection(CONST_LOADS, 'standard', L);
      const expected = 500 * Math.pow(1 - LAMBDA_CHRONIC, L);
      assert.ok(Math.abs(p.chronicAtReturn - expected) < 1e-9,
        `L=${L}: chronicAtReturn ${p.chronicAtReturn} != ${expected}`);
    }
  });

  test('acute load at return matches closed-form decay for constant history', () => {
    for (const L of RTP_LAYOFFS) {
      const sim = buildRTPSimulation(CONST_LOADS, 'standard', L);
      const acuteSeries = ewma(sim.allLoads, LAMBDA_ACUTE);
      const expected = 500 * Math.pow(1 - LAMBDA_ACUTE, L);
      assert.ok(Math.abs(acuteSeries[sim.rampStartIndex - 1] - expected) < 1e-9);
    }
  });

  test('longer layoff lowers the starting chronic load', () => {
    const c7 = computeRTPProjection(CONST_LOADS, 'standard', 7).chronicAtReturn;
    const c14 = computeRTPProjection(CONST_LOADS, 'standard', 14).chronicAtReturn;
    const c21 = computeRTPProjection(CONST_LOADS, 'standard', 21).chronicAtReturn;
    assert.ok(c7 > c14 && c14 > c21, `${c7} !> ${c14} !> ${c21}`);
  });

  test('chronicDecayPct grows with layoff length', () => {
    const d7 = computeRTPProjection(CONST_LOADS, 'standard', 7).chronicDecayPct;
    const d14 = computeRTPProjection(CONST_LOADS, 'standard', 14).chronicDecayPct;
    const d21 = computeRTPProjection(CONST_LOADS, 'standard', 21).chronicDecayPct;
    assert.ok(d7 < d14 && d14 < d21);
    assert.ok(d7 > 0 && d21 < 100);
  });

  test('pre-layoff chronic load equals the engine chronic EWMA at the last logged day', () => {
    const p = computeRTPProjection(VARIED_LOADS, 'conservative', 14);
    const chronicSeries = ewma(VARIED_LOADS, LAMBDA_CHRONIC);
    assert.equal(p.preLayoffChronicLoad, chronicSeries[chronicSeries.length - 1]);
  });

  test('the denominator trap: 21-day layoff decays chronic load by more than half', () => {
    const p = computeRTPProjection(CONST_LOADS, 'standard', 21);
    assert.ok(p.chronicDecayPct > 50, `decay ${p.chronicDecayPct}% not > 50%`);
  });
});

// ============================================================
// Exact parity with the real engine
// ============================================================

describe('rtp: exact parity with the real EWMA/Banister/injury-risk engine', () => {
  test('every ramp-day metric equals a direct engine call on the combined series', () => {
    for (const history of [CONST_LOADS, VARIED_LOADS]) {
      for (const id of RTP_PROTOCOL_IDS) {
        for (const L of RTP_LAYOFFS) {
          const p = computeRTPProjection(history, id, L, { riskCoef: { b0: -2.5, b1: 0, b2: 3.0 } });
          const sim = buildRTPSimulation(history, id, L);
          // v24: the projection simulates the cap-clamped ramp (p.rampLoads);
          // the raw protocol ramp (sim.rampLoads) is kept for flagging.
          const allLoads = [...history, ...new Array(L).fill(0), ...p.rampLoads];
          const acuteSeries = ewma(allLoads, LAMBDA_ACUTE);
          const chronicSeries = ewma(allLoads, LAMBDA_CHRONIC);
          const acwrSeries = ewmaACWR(allLoads);
          const ban = banister(allLoads);
          const readyPct = readinessPercentile(ban.readiness);

          assert.equal(p.days.length, RTP_DAYS);
          for (let i = 0; i < RTP_DAYS; i++) {
            const idx = sim.rampStartIndex + i;
            const d = p.days[i];
            assert.equal(d.day, i + 1);
            assert.equal(d.plannedLoad, p.rampLoads[i]);
            assert.equal(d.rawPlannedLoad, sim.rampLoads[i]);
            assert.equal(d.capExceeded, sim.rampLoads[i] > p.rampLoads[i] + 1e-9);
            assert.equal(d.acuteLoad, acuteSeries[idx]);
            assert.equal(d.chronicLoad, chronicSeries[idx]);
            assert.equal(d.acwr, acwrSeries[idx]);
            assert.equal(d.acwrZone, acwrZone(acwrSeries[idx]));
            assert.equal(d.fitness, ban.fitness[idx]);
            assert.equal(d.fatigue, ban.fatigue[idx]);
            assert.equal(d.readiness, ban.readiness[idx]);
            assert.equal(d.readinessPct, readyPct[idx]);
            const expectedRisk = acwrSeries[idx] !== null
              ? injuryRisk(acwrSeries[idx], { b0: -2.5, b1: 0, b2: 3.0 })
              : null;
            assert.equal(d.injuryRisk, expectedRisk);
          }
        }
      }
    }
  });

  test('projections are deterministic across repeated calls', () => {
    const a = computeRTPProjection(VARIED_LOADS, 'aggressive', 21);
    const b = computeRTPProjection(VARIED_LOADS, 'aggressive', 21);
    assert.deepEqual(a.days, b.days);
    assert.deepEqual(a.summary, b.summary);
  });
});

// ============================================================
// Monotonicity
// ============================================================

describe('rtp: monotonicity properties', () => {
  const histories = { const500: CONST_LOADS, varied: VARIED_LOADS };
  for (const ds of getAllDatasets()) histories[ds.id] = ds.loads;

  test('longer layoff gives higher (or equal) peak ACWR for the same comeback load', () => {
    for (const [name, loads] of Object.entries(histories)) {
      for (const id of RTP_PROTOCOL_IDS) {
        const peaks = RTP_LAYOFFS.map((L) => computeRTPProjection(loads, id, L).summary.peakACWR);
        assert.ok(peaks[0] !== null && peaks[1] !== null && peaks[2] !== null,
          `${name}/${id}: null peak`);
        assert.ok(peaks[0] <= peaks[1] + 1e-9,
          `${name}/${id}: peak(7d) ${peaks[0]} > peak(14d) ${peaks[1]}`);
        assert.ok(peaks[1] <= peaks[2] + 1e-9,
          `${name}/${id}: peak(14d) ${peaks[1]} > peak(21d) ${peaks[2]}`);
      }
    }
  });

  test('conservative ramp produces fewer or equal high-risk days than standard, which produces fewer or equal than aggressive', () => {
    for (const [name, loads] of Object.entries(histories)) {
      for (const L of RTP_LAYOFFS) {
        const all = computeAllProtocols(loads, L);
        const c = all.conservative.summary.highRiskDays;
        const s = all.standard.summary.highRiskDays;
        const a = all.aggressive.summary.highRiskDays;
        assert.ok(c <= s, `${name} L=${L}: conservative ${c} > standard ${s}`);
        assert.ok(s <= a, `${name} L=${L}: standard ${s} > aggressive ${a}`);
      }
    }
  });

  test('conservative peak ACWR is <= aggressive peak ACWR for every history and layoff', () => {
    for (const [name, loads] of Object.entries(histories)) {
      for (const L of RTP_LAYOFFS) {
        const all = computeAllProtocols(loads, L);
        assert.ok(all.conservative.summary.peakACWR <= all.aggressive.summary.peakACWR + 1e-9,
          `${name} L=${L}`);
      }
    }
  });

  test('the trap is real: a 21-day layoff with the aggressive ramp spikes above 1.5 on constant load', () => {
    const p = computeRTPProjection(CONST_LOADS, 'aggressive', 21);
    assert.ok(p.summary.peakACWR > HIGH_RISK_ACWR,
      `peak ${p.summary.peakACWR} not above ${HIGH_RISK_ACWR}`);
    assert.ok(p.summary.highRiskDays > 0);
    // ...while the conservative ramp over the same layoff stays under it
    const c = computeRTPProjection(CONST_LOADS, 'conservative', 21);
    assert.ok(c.summary.peakACWR < HIGH_RISK_ACWR);
    assert.equal(c.summary.highRiskDays, 0);
  });
});

// ============================================================
// Summary metrics
// ============================================================

describe('rtp: summary metrics', () => {
  test('highRiskDays counts exactly the days with ACWR > 1.5', () => {
    const p = computeRTPProjection(VARIED_LOADS, 'aggressive', 21);
    const expected = p.days.filter((d) => d.acwr !== null && d.acwr > HIGH_RISK_ACWR).length;
    assert.equal(p.summary.highRiskDays, expected);
  });

  test('cautionDays counts exactly the days with 1.3 < ACWR <= 1.5', () => {
    const p = computeRTPProjection(VARIED_LOADS, 'standard', 14);
    const expected = p.days.filter((d) => d.acwr !== null && d.acwr > CAUTION_ACWR && d.acwr <= HIGH_RISK_ACWR).length;
    assert.equal(p.summary.cautionDays, expected);
  });

  test('peakACWR is the max day ACWR and peakACWRDay points at it', () => {
    for (const id of RTP_PROTOCOL_IDS) {
      const p = computeRTPProjection(VARIED_LOADS, id, 14);
      const values = p.days.map((d) => d.acwr).filter((v) => v !== null);
      assert.equal(p.summary.peakACWR, Math.max(...values));
      assert.equal(p.days[p.summary.peakACWRDay - 1].acwr, p.summary.peakACWR);
    }
  });

  test('dayRegains90 is the first day with chronic >= 90% pre-layoff AND ACWR <= 1.3', () => {
    const p = computeRTPProjection(CONST_LOADS, 'aggressive', 7);
    const target = CHRONIC_RECOVERY_TARGET * p.preLayoffChronicLoad;
    const expected = p.days.find((d) => d.chronicLoad >= target && d.acwr !== null && d.acwr <= CAUTION_ACWR);
    assert.equal(p.summary.dayRegains90, expected ? expected.day : null);
    // And no earlier day qualifies
    if (p.summary.dayRegains90 !== null) {
      for (const d of p.days) {
        if (d.day >= p.summary.dayRegains90) break;
        const qualifies = d.chronicLoad >= target && d.acwr !== null && d.acwr <= CAUTION_ACWR;
        assert.ok(!qualifies, `day ${d.day} should not qualify before day ${p.summary.dayRegains90}`);
      }
    }
  });

  test('dayRegains90 is null when the target is never safely reached', () => {
    // Conservative ramp on a 21-day layoff never regains 90% chronic in 28 days
    const p = computeRTPProjection(CONST_LOADS, 'conservative', 21);
    assert.equal(p.summary.dayRegains90, null);
  });

  test('zero-load athlete produces null peaks and zero high-risk days without crashing', () => {
    for (const L of RTP_LAYOFFS) {
      const all = computeAllProtocols(ZERO_LOADS, L);
      for (const id of RTP_PROTOCOL_IDS) {
        const p = all[id];
        assert.equal(p.summary.peakACWR, null);
        assert.equal(p.summary.highRiskDays, 0);
        assert.equal(p.summary.dayRegains90, null);
        assert.equal(p.preLayoffChronicLoad, 0);
        assert.equal(p.days.length, RTP_DAYS);
        for (const d of p.days) {
          assert.equal(d.acwr, null);
          assert.equal(d.injuryRisk, null);
          assert.equal(d.acwrZone, 'unknown');
        }
      }
    }
  });

  test('empty history does not crash and yields zero loads', () => {
    const p = computeRTPProjection([], 'standard', 14);
    assert.equal(p.days.length, RTP_DAYS);
    assert.equal(p.baselineLoad, 0);
    assert.equal(p.summary.peakACWR, null);
  });

  test('invalid protocol or layoff throws', () => {
    assert.throws(() => computeRTPProjection(CONST_LOADS, 'nope', 14), /Unknown RTP protocol/);
    assert.throws(() => computeRTPProjection(CONST_LOADS, 'standard', 10), /Layoff must be one of/);
  });

  test('computeAllProtocols returns all three protocols keyed by id', () => {
    const all = computeAllProtocols(CONST_LOADS, 14);
    assert.deepEqual(Object.keys(all), RTP_PROTOCOL_IDS);
    for (const id of RTP_PROTOCOL_IDS) {
      assert.equal(all[id].protocolId, id);
      assert.equal(all[id].layoffDays, 14);
    }
  });
});

// ============================================================
// OWASP-safe CSV export
// ============================================================

describe('rtp: OWASP-safe CSV export', () => {
  test('CSV has a header plus 3 protocols x 28 days = 84 data rows', () => {
    const all = computeAllProtocols(CONST_LOADS, 14);
    const csv = buildRTPCsv(all, 14, 'Test Athlete');
    const lines = csv.split('\n');
    assert.equal(lines.length, 85);
    assert.ok(lines[0].includes('athlete'));
    assert.ok(lines[0].includes('protocol'));
    assert.ok(lines[0].includes('ewma_acwr'));
    assert.ok(lines[0].includes('injury_risk'));
  });

  test('CSV round-trips through the engine parseCSV', () => {
    const all = computeAllProtocols(VARIED_LOADS, 7);
    const csv = buildRTPCsv(all, 7, 'Round Trip');
    const parsed = parseCSV(csv);
    assert.equal(parsed.rows.length, 84);
    assert.equal(parsed.rows[0].athlete, 'Round Trip');
    assert.equal(parsed.rows[0].layoff_days, '7');
  });

  test('formula-injection athlete names are neutralized with a leading apostrophe', () => {
    const all = computeAllProtocols(CONST_LOADS, 14);
    const malicious = [
      '=cmd|\'/c calc\'!A0',
      '+cmd|\'/c calc\'!A0',
      '-cmd|\'/c calc\'!A0',
      '@SUM(1+1)*cmd|\'/c calc\'!A0',
      '\t=1+1',
      '\r=1+1',
    ];
    for (const name of malicious) {
      const csv = buildRTPCsv(all, 14, name);
      // No data line may open with a raw formula-trigger character: the
      // athlete cell is always apostrophe-prefixed (or quoted) by toCSV.
      const dataLines = csv.split('\n').slice(1);
      assert.equal(dataLines.length, 84);
      for (const line of dataLines) {
        assert.ok(!/^[=+\-@\t\r]/.test(line),
          `line opens with a formula trigger for ${JSON.stringify(name)}: ${JSON.stringify(line.slice(0, 24))}`);
      }
      // And the parsed cell keeps the protective apostrophe
      const parsed = parseCSV(csv);
      assert.equal(parsed.rows.length, 84);
      assert.ok(parsed.rows[0].athlete.startsWith("'"),
        `parsed athlete ${JSON.stringify(parsed.rows[0].athlete)} lost the apostrophe`);
    }
  });

  test('ordinary athlete names are not modified', () => {
    const all = computeAllProtocols(CONST_LOADS, 14);
    const csv = buildRTPCsv(all, 14, 'Sample Athlete');
    const parsed = parseCSV(csv);
    assert.equal(parsed.rows[0].athlete, 'Sample Athlete');
  });

  test('numeric cells stay numeric (no apostrophe prefix)', () => {
    const all = computeAllProtocols(CONST_LOADS, 14);
    const csv = buildRTPCsv(all, 14, 'Numbers');
    const parsed = parseCSV(csv);
    const row = parsed.rows[0];
    assert.ok(/^-?\d+(\.\d+)?$/.test(row.planned_load_au), `planned_load_au ${row.planned_load_au}`);
    assert.ok(/^-?\d+(\.\d+)?$/.test(row.ewma_acwr), `ewma_acwr ${row.ewma_acwr}`);
    assert.ok(/^-?\d+(\.\d+)?$/.test(row.injury_risk), `injury_risk ${row.injury_risk}`);
  });

  test('buildRTPCsv routes through the engine toCSV neutralizer', () => {
    // Direct engine behavior for a formula-trigger string cell
    assert.equal(toCSV([{ athlete: '=1+1', day: 1 }]), "athlete,day\n'=1+1,1");
    // The RTP export shows the same neutralization on the athlete column
    const all = computeAllProtocols(CONST_LOADS, 14);
    const csv = buildRTPCsv(all, 14, '=1+1');
    assert.ok(csv.split('\n')[1].startsWith("'=1+1,"));
  });
});

// ============================================================
// Integration with real preset datasets
// ============================================================

describe('rtp: integration with real preset datasets', () => {
  const datasets = getAllDatasets();

  test('all preset athletes produce valid projections for all protocols and layoffs', () => {
    for (const ds of datasets) {
      for (const L of RTP_LAYOFFS) {
        const all = computeAllProtocols(ds.loads, L);
        for (const id of RTP_PROTOCOL_IDS) {
          const p = all[id];
          assert.equal(p.days.length, RTP_DAYS);
          assert.ok(p.summary);
          assert.ok(Number.isFinite(p.summary.chronicRecoveryPct));
          assert.ok(Number.isFinite(p.chronicDecayPct));
          for (const d of p.days) {
            assert.ok(d.acwr === null || Number.isFinite(d.acwr));
            assert.ok(Number.isFinite(d.chronicLoad));
            assert.ok(Number.isFinite(d.fitness));
          }
        }
      }
    }
  });

  test('every preset athlete shows the denominator trap: peak ACWR rises with layoff length on the aggressive ramp', () => {
    for (const ds of datasets) {
      const p7 = computeRTPProjection(ds.loads, 'aggressive', 7).summary.peakACWR;
      const p21 = computeRTPProjection(ds.loads, 'aggressive', 21).summary.peakACWR;
      assert.ok(p21 >= p7 - 1e-9, `${ds.id}: ${p21} < ${p7}`);
    }
  });
});

// ============================================================
// Static hygiene: SW, version, HTML, wiring, safe DOM, docs
// ============================================================

describe('rtp: static hygiene and wiring', () => {
  test('sw.js bumps the cache to loadpulse-v34 with the prefix scoped', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v34'"));
    assert.ok(SW_JS.includes("const CACHE_PREFIX = 'loadpulse-'"));
    assert.ok(!SW_JS.includes('loadpulse-v20'));
  });

  test('sw.js precaches the new RTP modules', () => {
    assert.ok(SW_JS.includes("'js/rtp.js'"));
    assert.ok(SW_JS.includes("'js/charts/rtp-chart.js'"));
  });

  test('sw.js keeps synchronous event.waitUntil() in install and activate', () => {
    const waitUntilCount = (SW_JS.match(/event\.waitUntil\(/g) || []).length;
    assert.ok(waitUntilCount >= 2, `expected >= 2 waitUntil calls, found ${waitUntilCount}`);
    assert.ok(SW_JS.includes("addEventListener('install'"));
    assert.ok(SW_JS.includes("addEventListener('activate'"));
  });

  test('version.js and package.json are bumped to v28', () => {
    assert.ok(VERSION_JS.includes("VERSION = '33.0.0'"));
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v33'"));
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v34'"));
    assert.ok(PACKAGE_JSON.includes('"version": "33.0.0"'));
  });

  test('index.html contains the RTP planner card with 7d/14d/21d buttons', () => {
    assert.ok(INDEX_HTML.includes('id="rtp-card"'));
    assert.ok(INDEX_HTML.includes('id="rtp-chart"'));
    assert.ok(INDEX_HTML.includes('id="rtp-cards"'));
    assert.ok(INDEX_HTML.includes('id="rtp-export-csv"'));
    assert.ok(INDEX_HTML.includes('id="rtp-disclosure"'));
    for (const L of RTP_LAYOFFS) {
      assert.ok(INDEX_HTML.includes(`data-layoff="${L}"`), `missing ${L}d button`);
    }
    const btnCount = (INDEX_HTML.match(/rtp-layoff-btn/g) || []).length;
    assert.ok(btnCount >= 3, `expected >= 3 layoff buttons, found ${btnCount}`);
  });

  test('main.js wires the RTP planner, CSV export, and beforeprint listener', () => {
    assert.ok(MAIN_JS.includes('renderRTPPlanner'));
    assert.ok(MAIN_JS.includes("'.rtp-layoff-btn'"));
    assert.ok(MAIN_JS.includes("$('rtp-export-csv')"));
    assert.ok(MAIN_JS.includes("addEventListener('beforeprint', populatePrintSheet)"));
    assert.ok(MAIN_JS.includes('handleRTPExportCSV'));
    assert.ok(MAIN_JS.includes('computeAllProtocols'));
    assert.ok(MAIN_JS.includes('buildRTPCsv'));
    assert.ok(MAIN_JS.includes('renderRTPChart'));
  });

  test('print sheet model and renderer include the RTP section', () => {
    assert.ok(PRINT_SHEET_JS.includes('Return-to-Play Ramp'));
    assert.ok(MAIN_JS.includes('model.rtp'));
  });

  test('new RTP modules use zero innerHTML sinks', () => {
    // Match actual .innerHTML usage, not the word in prose comments
    assert.ok(!/\.innerHTML\b/.test(RTP_JS), 'js/rtp.js contains an innerHTML sink');
    assert.ok(!/\.innerHTML\b/.test(RTP_CHART_JS), 'js/charts/rtp-chart.js contains an innerHTML sink');
    assert.ok(!/insertAdjacentHTML|document\.write|outerHTML\b/.test(RTP_JS));
    assert.ok(!/insertAdjacentHTML|document\.write|outerHTML\b/.test(RTP_CHART_JS));
  });

  test('the RTP region of main.js uses zero innerHTML (createElement/textContent only)', () => {
    const start = MAIN_JS.indexOf('v19: 28-Day Return-to-Play');
    const end = MAIN_JS.indexOf('Risk-model options shared by the ceiling');
    assert.ok(start > 0 && end > start, 'RTP region markers not found');
    const region = MAIN_JS.slice(start, end);
    assert.ok(!region.includes('innerHTML'), 'RTP region of main.js contains innerHTML');
    assert.ok(region.includes('createElement'));
    assert.ok(region.includes('textContent'));
  });

  test('the RTP chart renderer uses createElementNS and replaceChildren only', () => {
    assert.ok(RTP_CHART_JS.includes('createElementNS'));
    assert.ok(RTP_CHART_JS.includes('replaceChildren'));
    assert.ok(RTP_CHART_JS.includes('textContent'));
    assert.ok(!RTP_CHART_JS.includes('insertAdjacentHTML'));
    assert.ok(!RTP_CHART_JS.includes('document.write'));
  });

  test('the RTP chart fixes the 0.5 to 2.2 y-domain with 1.3 and 1.5 reference lines', () => {
    assert.ok(RTP_CHART_JS.includes('const Y_MIN = 0.5'));
    assert.ok(RTP_CHART_JS.includes('const Y_MAX = 2.2'));
    assert.ok(RTP_CHART_JS.includes('const CAUTION_LINE = 1.3'));
    assert.ok(RTP_CHART_JS.includes('const HIGH_RISK_LINE = 1.5'));
    assert.ok(RTP_CHART_JS.includes("'data-role': 'rtp-curve'"));
  });

  test('layoff buttons and cards meet the 44x44px touch target minimum in CSS', () => {
    const layoffBlock = STYLES_CSS.match(/\.rtp-layoff-btn\s*\{([^}]+)\}/);
    assert.ok(layoffBlock, 'missing .rtp-layoff-btn rule');
    assert.ok(layoffBlock[1].includes('min-height: 44px'));
    assert.ok(layoffBlock[1].includes('min-width: 44px'));
    const cardBlock = STYLES_CSS.match(/\.rtp-card\s*\{([^}]+)\}/);
    assert.ok(cardBlock, 'missing .rtp-card rule');
    assert.ok(cardBlock[1].includes('min-height: 44px'));
  });

  test('new RTP code and markup contain no em dash or en dash', () => {
    for (const [name, content] of [
      ['js/rtp.js', RTP_JS],
      ['js/charts/rtp-chart.js', RTP_CHART_JS],
    ]) {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    }
    const htmlStart = INDEX_HTML.indexOf('v19: 28-Day Return-to-Play');
    const htmlEnd = INDEX_HTML.indexOf('</section>', htmlStart);
    const htmlRegion = INDEX_HTML.slice(htmlStart, htmlEnd);
    assert.ok(!htmlRegion.includes('\u2014') && !htmlRegion.includes('\u2013'), 'RTP HTML region contains a dash');
    const cssStart = STYLES_CSS.indexOf('v19: 28-Day Return-to-Play');
    const cssEnd = STYLES_CSS.indexOf('/* ----------', cssStart + 10);
    const cssRegion = STYLES_CSS.slice(cssStart, cssEnd > cssStart ? cssEnd : cssStart + 4000);
    assert.ok(!cssRegion.includes('\u2014') && !cssRegion.includes('\u2013'), 'RTP CSS region contains a dash');
  });

  test('zero diff in pinned engine files and LICENSE (SHA-256; v29 intentionally modifies ablation.js, csv.js, ewma.js)', () => {
    for (const [relPath, expected] of Object.entries(ENGINE_BASE_SHA256)) {
      const actual = sha256File(relPath);
      assert.equal(actual, expected, `${relPath} was modified (expected 0 diff)`);
    }
  });

  test('new module files exist outside js/engine/', () => {
    // js/rtp.js and js/charts/rtp-chart.js are additive; the hash test above
    // proves no pre-existing engine file changed.
    assert.ok(RTP_JS.length > 0);
    assert.ok(RTP_CHART_JS.length > 0);
    assert.ok(!ENGINE_FILE_KEYS.includes('js/rtp.js'));
    assert.ok(!ENGINE_FILE_KEYS.includes('js/charts/rtp-chart.js'));
  });
});

// ============================================================
// WCAG AA contrast for the new chart colors (both themes)
// ============================================================

describe('rtp: WCAG AA contrast of new SVG colors in light and dark', () => {
  // Curve colors: conservative --low, standard --sweet, aggressive --accent
  // Reference lines: 1.3 --caution, 1.5 --danger. Labels: --text-muted.
  const curveVars = ['low', 'sweet', 'accent'];
  const lineVars = ['caution', 'danger'];

  test('curve colors meet WCAG 1.4.11 (>= 3.0:1) against the page background in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      const elevated = extractVar(STYLES_CSS, 'bg-elevated', theme);
      assert.ok(bg && elevated, `missing bg vars for ${theme}`);
      for (const v of curveVars) {
        const color = extractVar(STYLES_CSS, v, theme);
        assert.ok(color, `missing --${v} for ${theme}`);
        const cBg = contrastRatio(color, bg);
        const cElev = contrastRatio(color, elevated);
        assert.ok(cBg >= 3.0, `${theme} --${v} vs --bg: ${cBg.toFixed(2)} < 3.0`);
        assert.ok(cElev >= 3.0, `${theme} --${v} vs --bg-elevated: ${cElev.toFixed(2)} < 3.0`);
      }
    }
  });

  test('reference line colors meet WCAG 1.4.11 (>= 3.0:1) against the page background in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      for (const v of lineVars) {
        const color = extractVar(STYLES_CSS, v, theme);
        assert.ok(color, `missing --${v} for ${theme}`);
        const c = contrastRatio(color, bg);
        assert.ok(c >= 3.0, `${theme} --${v} vs --bg: ${c.toFixed(2)} < 3.0`);
      }
    }
  });

  test('chart label color (--text-muted) meets WCAG AA (>= 4.5:1) in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      const muted = extractVar(STYLES_CSS, 'text-muted', theme);
      assert.ok(bg && muted, `missing vars for ${theme}`);
      const c = contrastRatio(muted, bg);
      assert.ok(c >= 4.5, `${theme} --text-muted vs --bg: ${c.toFixed(2)} < 4.5`);
    }
  });

  test('reference line label colors meet WCAG AA text contrast (>= 4.5:1) in both themes', () => {
    // The 1.3/1.5 line labels are bold 10px text drawn in --caution/--danger
    for (const theme of ['light', 'dark']) {
      const bg = extractVar(STYLES_CSS, 'bg', theme);
      for (const v of lineVars) {
        const color = extractVar(STYLES_CSS, v, theme);
        const c = contrastRatio(color, bg);
        assert.ok(c >= 4.5, `${theme} --${v} label vs --bg: ${c.toFixed(2)} < 4.5`);
      }
    }
  });

  test('active layoff button (--on-accent on --accent) meets WCAG AA in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const accent = extractVar(STYLES_CSS, 'accent', theme);
      const onAccent = extractVar(STYLES_CSS, 'on-accent', theme);
      assert.ok(accent && onAccent, `missing accent vars for ${theme}`);
      const c = contrastRatio(onAccent, accent);
      assert.ok(c >= 4.5, `${theme} --on-accent vs --accent: ${c.toFixed(2)} < 4.5`);
    }
  });

  test('RTP card text (--text on --bg-elevated, --text-muted on --bg-elevated) meets WCAG AA in both themes', () => {
    for (const theme of ['light', 'dark']) {
      const elevated = extractVar(STYLES_CSS, 'bg-elevated', theme);
      const text = extractVar(STYLES_CSS, 'text', theme);
      const muted = extractVar(STYLES_CSS, 'text-muted', theme);
      assert.ok(elevated && text && muted, `missing vars for ${theme}`);
      assert.ok(contrastRatio(text, elevated) >= 4.5, `${theme} --text vs --bg-elevated`);
      assert.ok(contrastRatio(muted, elevated) >= 4.5, `${theme} --text-muted vs --bg-elevated`);
    }
  });
});
