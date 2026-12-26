import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlanSession } from '../js/engine/plan-session.js';
import { computeTriage, formatVerdict } from '../js/engine/triage.js';
import {
  suggestTaper, validatePlan, computeSafeDailyLoadCeiling, projectDailyRisk, projectACWR, describeGaps,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, TARGET_RISK,
} from '../js/engine/optimizer.js';
import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR, uncoupledACWR } from '../js/engine/ewma.js';
import { buildMultiFeatureMatrix, fitMultiFeatureLogistic, trainTestSplit } from '../js/engine/injury-risk.js';
import { buildReport } from '../js/ui/export.js';
import { banister } from '../js/engine/banister.js';

const WEEK = [400, 500, 450, 550, 600, 300, 0];
const weeks = (n, scale = 1) => Array.from({ length: n * 7 }, (_, i) => WEEK[i % 7] * scale);
const TOURNAMENT_WEEK = [...weeks(5), 1200, 1400, 1500, 1300, 1600, 1500, 1500];
const HARD_WEEK = [...weeks(5, 1.3), 1800, 2000, 2200, 1900, 2300, 2100, 2410];

const matrix = (loads) => buildMultiFeatureMatrix(ewmaACWR(loads), computeFatigueSeries(loads), computeMonotonySeries(loads));

/** Fit the pooled model the way the app does after an upload joins the roster. */
function rosterModel(datasets) {
  const X = [];
  const Y = [];
  for (const ds of datasets) {
    const { trainX, trainY, trainSize } = trainTestSplit(matrix(ds.loads), ds.injuries, 0.6);
    const start = trainSize > 7 ? 7 : 0;
    X.push(...trainX.slice(start));
    Y.push(...trainY.slice(start));
  }
  const weights = fitMultiFeatureLogistic(X, Y, { learningRate: 0.1, iterations: 3000, l2: 0.01 });
  return { weights, trainingFeatures: X, trainLabels: Y, l2: 0.01 };
}

const presets = getAllDatasets();
function scenario(id, loads) {
  const datasets = loads ? [...presets, { id, name: id, loads, injuries: loads.map(() => 0) }] : presets;
  const model = rosterModel(datasets);
  const ds = datasets.find((d) => d.id === id) ?? datasets[0];
  const entry = (d) => ({
    id: d.id, name: d.name, sport: 'Test', loads: d.loads, dates: [], ewma: ewmaACWR(d.loads), uncoupled: uncoupledACWR(d.loads), dailyRisk: 0.1,
  });
  return {
    loads: ds.loads,
    limits: { modelType: 'multi', targetRisk: TARGET_RISK, weights: model.weights, trainingFeatures: model.trainingFeatures, l2: model.l2 },
    triage: computeTriage([entry(ds)], model),
    roster: computeTriage(datasets.map(entry), model),
  };
}
const tournament = scenario('tournament', TOURNAMENT_WEEK);
const hard = scenario('hard', HARD_WEEK);
const byPreset = presets.map((p) => [p, scenario(p.id)]);

for (const [name, s] of [['Tournament Week', tournament], ['Hard Week', hard]]) {
  test(`${name}: withinTarget is false and no load meets both limits`, () => {
    const { limit } = s.triage.lead;
    assert.equal(limit.withinTarget, false);
    for (let load = 0; load <= 3000; load += 10) {
      const risk = projectDailyRisk(s.loads, [load], s.limits.weights)[0];
      const acwr = projectACWR(s.loads, [load])[0];
      assert.ok(risk > TARGET_RISK || acwr > SWEET_SPOT_MAX, `${load} AU meets both limits`);
    }
  });

  test(`${name}: board drops "Safe" and "Cap" and explains why rest is needed`, () => {
    const v = formatVerdict(s.triage);
    assert.equal(v.noSafeLoad, true);
    assert.equal(v.action, 'Full rest tomorrow');
    assert.equal(v.ceilingLabel, 'Minimum load tested');
    assert.match(v.warning, /^Rest \/ recovery needed: no load meets \u2264 20% risk and ACWR \u2264 1\.30\. The minimum tested \d+ AU still yields \d+\.\d+% risk, ACWR 1\.\d+; full rest yields/);
    assert.doesNotMatch(JSON.stringify(v), /safe daily|cap tomorrow|up to/i);
  });

  test(`${name}: planner and exports carry the same warning`, () => {
    const result = computeSafeDailyLoadCeiling(s.loads, s.limits);
    const reason = formatVerdict(s.triage).warning.split('needed: ')[1];
    assert.ok(result.message.includes(reason));
    assert.ok(suggestTaper(s.loads, { limits: s.limits }).shortfalls.some((x) => x.day === 1));
    const loads = s.loads;
    const report = buildReport(
      { name: 'x', sport: 'x', dates: loads.map(String), loads, injuries: loads.map(() => 0) },
      { ewma: ewmaACWR(loads), coupled: loads.map(() => null), uncoupled: uncoupledACWR(loads), banister: banister(loads) },
      null, s.limits.weights, s.limits.trainingFeatures
    );
    assert.equal(report.safe_daily_load_ceiling.daily_ceilings[0].within_target, false);
    assert.ok(report.safe_daily_load_ceiling.note.includes(reason));
  });

  test(`${name}: Day 1 never exceeds the board figure and only Day 1 stays over the limits`, () => {
    const unlimited = suggestTaper(s.loads).plan[0].suggestedLoad;
    const session = new PlanSession();
    session.optimize('x', s.loads, s.limits);
    assert.ok(unlimited > 3 * s.triage.lead.ceilingNext, 'fixture must reproduce the old contradiction');
    assert.ok(session.loads[0] <= s.triage.lead.ceilingNext);
    const { violations } = validatePlan(s.loads, session.loads, { limits: s.limits });
    assert.ok(violations.length > 0);
    assert.ok(violations.every((x) => x.startsWith('Day 1: ')), violations.join('; '));
    assert.ok(violations.every((x) => !x.includes('zero load')));
  });
}

test('Tournament Week: exact reviewer numbers (975 AU Day 1 against a 240 AU figure)', () => {
  assert.equal(suggestTaper(TOURNAMENT_WEEK).plan[0].suggestedLoad, 975);
  assert.equal(Math.floor(tournament.triage.lead.ceilingNext), 240);
  assert.equal(suggestTaper(TOURNAMENT_WEEK, { limits: tournament.limits }).plan[0].suggestedLoad, 0);
});

test('Hard Week: old Day 1 was 1,566.5 AU', () => {
  assert.equal(suggestTaper(HARD_WEEK).plan[0].suggestedLoad, 1566.5);
});

test('opening the taper after merely rendering the planner optimizes, not the baseline', () => {
  const { loads, limits, triage } = scenario(presets[0].id);
  const session = new PlanSession();
  session.ensure('guard', loads);
  assert.equal(session.loads[0], 5341);
  assert.equal(validatePlan(loads, session.loads).violations.length, 6);
  assert.equal(session.hasEdits('guard'), false, 'rendering must not count as a coach edit');
  session.optimize('guard', loads, limits);
  assert.ok(session.loads[0] <= triage.lead.ceilingNext);
  assert.deepEqual(validatePlan(loads, session.loads, { limits }).violations, []);
});

test('rest advice survives redraws and clears when the plan changes', () => {
  const { loads, limits } = tournament;
  const session = new PlanSession();
  session.optimize('a', loads, limits);
  session.ensure('a', loads);
  assert.equal(session.suggestion.shortfalls[0].day, 1);
  assert.equal(session.suggestion.shortfalls[0].recoveryLoad, 0);
  session.edit(0, 100);
  assert.equal(session.suggestion, null);
  session.optimize('a', loads, limits);
  session.reset('a', loads);
  assert.equal(session.suggestion, null);
  session.optimize('a', loads, limits);
  session.selectAthlete('b');
  assert.equal(session.suggestion, null);
});

test('coachEdited: set only by edits, cleared by reset, optimize and athlete switch', () => {
  const loads = presets[0].loads;
  const session = new PlanSession();
  session.ensure('a', loads);
  session.edit(2, 123);
  assert.equal(session.hasEdits('a'), true);
  assert.equal(session.hasEdits('b'), false);
  session.ensure('a', loads);
  session.selectAthlete('a');
  assert.equal(session.loads[2], 123, 're-rendering keeps the coach plan');
  session.reset('a', loads);
  assert.equal(session.coachEdited, false);
  session.edit(0, 50);
  session.optimize('a', loads);
  assert.equal(session.coachEdited, false);
  session.edit(0, 50);
  session.selectAthlete('b');
  assert.equal(session.coachEdited, false);
  session.selectAthlete('a');
  assert.equal(session.hasEdits('a'), false);
});

test('edit: blank, negative and non-finite entries become 0', () => {
  const session = new PlanSession();
  session.ensure('a', presets[0].loads);
  for (const bad of [NaN, -5, Infinity]) {
    session.edit(0, bad);
    assert.equal(session.loads[0], 0);
  }
});

test('every preset taper meets both limits on all days and lands in the sweet spot', () => {
  for (const [p, { loads, limits, triage }] of byPreset) {
    const t = suggestTaper(loads, { limits });
    const plan = t.plan.map((d) => d.suggestedLoad);
    assert.ok(plan[0] <= triage.lead.ceilingNext, p.name);
    assert.deepEqual(validatePlan(loads, plan, { limits }).violations, [], p.name);
    assert.ok(t.finalACWR >= SWEET_SPOT_MIN && t.finalACWR <= SWEET_SPOT_MAX, `${p.name} ends at ${t.finalACWR}`);
    assert.ok(t.fitnessPreserved, p.name);
  }
});

test('Pitcher restarts the ramp from the floor after a nonzero forced cut', () => {
  const [, { loads, limits }] = byPreset.find(([p]) => /Pitcher/.test(p.name));
  const { plan } = suggestTaper(loads, { limits });
  assert.equal(plan[4].suggestedLoad, 93.8);
  assert.equal(plan[5].suggestedLoad, 304.4);
});

test('Sprinter ceiling reaches the conservative search cap and discloses the bound', () => {
  const [, { loads, limits }] = byPreset.find(([p]) => /Sprinter/.test(p.name));
  const result = computeSafeDailyLoadCeiling(loads, limits);
  assert.equal(result.ceilings[0].ceilingLoad, 552.6);
  assert.match(result.message, /2\.5x the starting chronic load average/);
});

test('validatePlan with limits flags modeled risk above the target', () => {
  const [, { loads, limits }] = byPreset.find(([p]) => /Pitcher/.test(p.name));
  const plan = suggestTaper(loads).plan.map((d) => d.suggestedLoad);
  assert.ok(validatePlan(loads, plan).valid);
  assert.match(validatePlan(loads, plan, { limits }).violations[0], /^Day 1: modeled injury risk 2\d\.\d% above the 20% target$/);
});

test('Soccer Midfielder: ceiling is not sold as "up to" because lower loads break the target', () => {
  const [, { loads, limits, triage }] = byPreset.find(([p]) => /Soccer/.test(p.name));
  assert.ok(projectDailyRisk(loads, [554], limits.weights)[0] > TARGET_RISK);
  assert.equal(describeGaps(triage.lead.limit), '550 to 1,197 AU');
  const v = formatVerdict(triage);
  assert.equal(v.action, 'Hold, ceiling 1,978 AU tomorrow');
  assert.equal(v.ceilingLabel, 'Day 1 ceiling');
  assert.match(v.ceilingDetail, /2\.5x the chronic load average/);
  assert.match(v.warning, /not every lower load does: 550 to 1,197 AU would exceed 20% modeled daily risk/);
});

test('gaps: listed ranges break the target and every other load under the ceiling meets it', () => {
  for (const [p, { loads, limits, triage }] of byPreset) {
    const { ceilingLoad, gaps } = triage.lead.limit;
    for (let load = 0; load <= ceilingLoad; load += 7) {
      const ok = projectDailyRisk(loads, [load], limits.weights)[0] <= TARGET_RISK
        && projectACWR(loads, [load])[0] <= SWEET_SPOT_MAX;
      const inGap = gaps.some((g) => load > (g.below ?? -1) && load < g.above);
      assert.equal(ok, !inGap, `${p.name} at ${load} AU`);
    }
  }
});

test('loads under the usual floor are used when they are the only ones that qualify', () => {
  // ACWR only: rest alone brings a 1.55 to 1.61 athlete back under 1.30
  const loads = [...Array(35).fill(400), ...Array(6).fill(1300)];
  const flat = { modelType: 'multi', weights: [-4, 0, 0, 0, 0] };
  const acwr = ewmaACWR(loads).at(-1);
  assert.ok(acwr > 1.5 && acwr < 1.614, `fixture ACWR ${acwr}`);
  const [c] = computeSafeDailyLoadCeiling(loads, flat).ceilings;
  assert.equal(c.withinTarget, true);
  assert.ok(c.ceilingLoad < 0.3 * 600, `ceiling ${c.ceilingLoad} should sit under the usual floor`);
  assert.ok(c.projectedACWR <= SWEET_SPOT_MAX);
});
