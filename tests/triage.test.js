import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compoundRisk, repeatWeekRisk, baselineWeekRisk, computeTriage, formatVerdict, formatCeiling, formatPct,
} from '../js/engine/triage.js';
import { ewmaACWR, uncoupledACWR, acwrZone } from '../js/engine/ewma.js';
import { computeSafeDailyLoadCeiling } from '../js/engine/optimizer.js';
import { getAllDatasets } from '../js/engine/datasets.js';

const WEIGHTS = [-2.0, 0.05, 0.5, 0.1, 0.6];
const LABELS = [0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const MODEL = { weights: WEIGHTS, trainLabels: LABELS };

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

test('computeTriage: danger athlete leads and the roster is ranked by score', () => {
  const t = computeTriage([athlete('a', varied(49)), athlete('b', rested), athlete('c', spiked)], MODEL);
  assert.equal(t.lead.id, 'c');
  assert.equal(t.lead.zone, 'danger');
  assert.deepEqual(t.ranked.map((r) => r.id), ['c', 'b', 'a']);
});

test('computeTriage: lead numbers match the underlying engine exactly', () => {
  const { lead } = computeTriage([athlete('c', spiked)], MODEL);
  const plan = computeSafeDailyLoadCeiling(spiked, { modelType: 'multi', weights: WEIGHTS });
  assert.equal(lead.acwr, ewmaACWR(spiked).at(-1));
  assert.equal(lead.uncoupled, uncoupledACWR(spiked).at(-1));
  assert.equal(lead.ceilingNext, plan.ceilings[0].ceilingLoad);
  assert.equal(lead.ceilingAvg, plan.avgCeiling);
  assert.equal(acwrZone(plan.ceilings[lead.sweetSpotDay - 1].projectedACWR), 'sweet');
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

test('formatVerdict: action wording follows the zone', () => {
  const action = (loads) => formatVerdict(computeTriage([athlete('x', loads)], MODEL)).action;
  assert.match(action([...varied(42), ...varied(7, 2)]), /^Cap tomorrow at [\d,]+ AU$/);
  assert.equal(action(spiked), 'Full rest tomorrow');
  assert.match(action(rested), /^Build, ceiling [\d,]+ AU tomorrow$/, 'lower loads break the target here');
  const steady = { ...MODEL, weights: [-4, 0, 0, 0, 0] };
  assert.match(formatVerdict(computeTriage([athlete('x', rested)], steady)).action, /^Build, up to [\d,]+ AU tomorrow$/);
  assert.match(action(varied(49)), /^Hold, up to [\d,]+ AU tomorrow$/);
  assert.equal(action(new Array(40).fill(0)), 'Log more sessions');
});

test('formatVerdict: says so when the load flag and the risk model disagree', () => {
  const lead = {
    id: 'g', name: 'Guard', zone: 'danger', acwr: 1.52, uncoupled: 3.5, risk7: 0.6,
    ceilingNext: 1418.1, ceilingAvg: 4056.1, recentAvg: 5341.3, sweetSpotDay: 1, asOf: null,
  };
  const v = formatVerdict({ lead, baseline: 0.75, topRisk: { id: 'p', name: 'Pitcher', risk7: 0.842 } });
  assert.match(v.note, /Flagged on load: modeled risk is 15\.0 points under baseline\./);
  assert.match(v.note, /Highest modeled risk: Pitcher, 84\.2%\./);
  const over = formatVerdict({ lead, baseline: 0.5, topRisk: lead });
  assert.match(over.note, /10\.0 points over baseline\./);
  assert.doesNotMatch(over.note, /Highest modeled risk/);
});

test('formatVerdict: short logs show N/A for uncoupled ACWR, never NaN', () => {
  const v = formatVerdict(computeTriage([athlete('s', varied(28))], MODEL));
  assert.equal(v.uncoupled, 'N/A');
  assert.equal(v.uncoupledDetail, 'needs 35 logged days');
  assert.doesNotMatch(JSON.stringify(v), /NaN|undefined/);
  assert.equal(formatVerdict(null), null);
});

test('formatVerdict: baseline reads as a separate cohort figure', () => {
  const v = formatVerdict(computeTriage([athlete('a', varied(49))], MODEL));
  assert.match(v.baseline, /^Projected if last week repeats\. Cohort baseline: \d+\.\d%\.$/);
});
