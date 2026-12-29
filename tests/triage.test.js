import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compoundRisk, repeatWeekRisk, baselineWeekRisk, computeTriage, formatVerdict, formatCeiling, formatPct,
  last7VsNormalWeek,
} from '../js/engine/triage.js';
import { ewmaACWR, uncoupledACWR, acwrZone } from '../js/engine/ewma.js';
import { computeSafeDailyLoadCeiling, computePersonalCap } from '../js/engine/optimizer.js';
import { getAllDatasets } from '../js/engine/datasets.js';

const WEIGHTS = [-2.0, 0.05, 0.5, 0.1, 0.6];
const LABELS = [0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const MODEL = { weights: WEIGHTS, trainLabels: LABELS, modelGated: false };

function athlete(id, loads, extra = {}) {
  return {
    id, name: `Athlete ${id}`, sport: 'Test', loads,
    dates: loads.map((_, i) => `day-${i}`),
    ewma: ewmaACWR(loads), uncoupled: uncoupledACWR(loads), dailyRisk: 0.1, ...extra,
  };
}
const varied = (n, scale = 1) => Array.from({ length: n }, (_, i) => (300 + (i % 7) * 60) * scale);
const spiked = [...varied(42), ...varied(7, 4)];
const rested = [...varied(42), ...varied(14, 0.1)];

test('compoundRisk: chance of at least one event, null on bad input', () => {
  assert.ok(Math.abs(compoundRisk([0.5, 0.5]) - 0.75) < 1e-12);
  assert.equal(compoundRisk([0, 0, 0]), 0);
  assert.equal(compoundRisk([]), null);
  assert.equal(compoundRisk([0.1, NaN]), null);
});

test('baselineWeekRisk: compounds training prevalence over 7 days', () => {
  assert.ok(Math.abs(baselineWeekRisk(LABELS) - (1 - 0.8 ** 7)) < 1e-12);
  assert.equal(baselineWeekRisk([]), null);
});

test('repeatWeekRisk: constant-risk model reduces to the closed form', () => {
  const p = 1 / (1 + Math.exp(2));
  assert.ok(Math.abs(repeatWeekRisk(varied(40), [-2, 0, 0, 0, 0]) - (1 - (1 - p) ** 7)) < 1e-12);
  assert.equal(repeatWeekRisk(varied(5), WEIGHTS), null);
  assert.equal(repeatWeekRisk(varied(40), null), null);
});

test('last7VsNormalWeek: computes ratio of last 7 days to median prior week', () => {
  const loads = varied(49);
  const result = last7VsNormalWeek(loads);
  assert.ok(result.ratio !== null);
  assert.ok(result.ratio > 0);
  assert.ok(result.label.length > 0);
  // Short history returns null
  assert.equal(last7VsNormalWeek(varied(10)).ratio, null);
});

test('computeTriage: danger athlete leads and the roster is ranked by score', () => {
  const t = computeTriage([athlete('a', varied(49)), athlete('b', rested), athlete('c', spiked)], MODEL);
  assert.equal(t.lead.id, 'c');
  assert.equal(t.lead.zone, 'danger');
  assert.deepEqual(t.ranked.map((r) => r.id), ['c', 'b', 'a']);
});

test('computeTriage: uses rule-based ceiling with personal cap', () => {
  const t = computeTriage([athlete('c', spiked)], MODEL);
  assert.ok(t.lead.personalCap !== undefined);
  // P0-1: the spiked case is infeasible (even rest keeps ACWR above 1.30),
  // so safeCeiling is null and the fallback is stored separately. A numeric
  // ceiling must never be presented as safe for an infeasible day.
  const dayOne = computeSafeDailyLoadCeiling(spiked, { days: 1, ruleBasedOnly: true, riskSupported: false }).ceilings[0];
  if (dayOne.withinTarget) {
    assert.ok(t.lead.ceilingNext !== null);
    const cap = computePersonalCap(spiked);
    if (Number.isFinite(cap)) {
      assert.ok(t.lead.ceilingNext <= cap + 0.1, `ceiling ${t.lead.ceilingNext} should be <= personal cap ${cap}`);
    }
  } else {
    assert.equal(t.lead.ceilingNext, null);
    assert.ok(dayOne.fallbackAction === 'full_rest' || dayOne.fallbackAction === 'recovery');
    assert.ok(Number.isFinite(dayOne.residualACWR));
  }
});

test('computeTriage: changing the roster changes the verdict', () => {
  const before = computeTriage([athlete('a', varied(49))], MODEL);
  const after = computeTriage([athlete('a', varied(49)), athlete('new', spiked)], MODEL);
  assert.equal(before.lead.id, 'a');
  assert.equal(after.lead.id, 'new');
  assert.equal(computeTriage([], MODEL), null);
});

test('computeTriage: preset roster leads with its only danger-zone athlete', () => {
  const roster = getAllDatasets().map((d) => athlete(d.id, d.loads));
  const t = computeTriage(roster, MODEL);
  assert.equal(t.lead.zone, 'danger');
  assert.equal(t.ranked.filter((r) => r.zone === 'danger').length, 1);
});

test('formatCeiling: rounds down so the display never exceeds the limit', () => {
  assert.equal(formatCeiling(552.6), '552');
  assert.equal(formatCeiling(1418.9), '1,418');
  assert.equal(formatCeiling(null), 'N/A');
});

test('formatPct: near-certain risk is never shown as 100%', () => {
  assert.equal(formatPct(0.6416), '64.2%');
  assert.equal(formatPct(0.99997), '>99.9%');
  assert.equal(formatPct(null), 'N/A');
});

test('formatVerdict: returns weekVsNormal fields and ceiling label', () => {
  const v = formatVerdict(computeTriage([athlete('x', varied(49))], MODEL));
  assert.ok(v.weekVsNormalLabel !== undefined);
  assert.ok(v.weekVsNormalDetail !== undefined);
  assert.ok(v.ceilingLabel.includes('Highest load within limits') || v.ceilingLabel.includes('No load within limits'));
  assert.ok(v.ceilingDetail.length > 0);
});

test('formatVerdict: labels model risk as experimental when not gated', () => {
  const v = formatVerdict(computeTriage([athlete('x', varied(49))], { ...MODEL, modelGated: false }));
  assert.equal(v.risk, 'experimental');
  assert.ok(v.baseline.includes('experimental'));
});

test('formatVerdict: short logs show N/A for uncoupled ACWR, never NaN', () => {
  const v = formatVerdict(computeTriage([athlete('s', varied(28))], MODEL));
  assert.equal(v.uncoupled, 'N/A');
  assert.equal(v.uncoupledDetail, 'needs 35 logged days');
  assert.doesNotMatch(JSON.stringify(v), /NaN|undefined/);
  assert.equal(formatVerdict(null), null);
});
