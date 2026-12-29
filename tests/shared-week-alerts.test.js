import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanSession } from '../js/engine/plan-session.js';
import { buildShareHash, parseShareHash } from '../js/ui/share-link.js';
import { buildPreset, optimizeToCeiling } from '../js/load-composer.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';
import { buildEvidencePack, verifyEvidencePack, weeklyAlertCounts } from '../js/engine/evidence-pack.js';

const roster = getAllDatasets();
const guard = roster.find((ds) => ds.id === 'bball-guard');
const ids = roster.map((ds) => ds.id);

function roundTrip(session, id) {
  const hash = buildShareHash({ v: 1, a: id, p: session.snapshot(id), c: null }, ids);
  const decoded = parseShareHash(hash, ids);
  assert.equal(decoded.a, id);
  const receiver = new PlanSession();
  receiver.replaceWeek(decoded.a, decoded.p.l);
  receiver.ensure(id, roster.find((ds) => ds.id === id).loads);
  assert.ok(receiver.hasEdits(id));
  return receiver.loads;
}

test('each initial week equals the composer baseline, with reset kept distinct', () => {
  const plan = new PlanSession();
  for (const ds of roster) {
    plan.ensure(ds.id, ds.loads);
    assert.deepEqual(plan.loads, buildPreset('current', ds.loads));
    assert.equal(plan.hasEdits(ds.id), false);
    plan.reset(ds.id, ds.loads);
    assert.deepEqual(plan.loads, Array(7).fill(Math.round(ds.loads.slice(-7).reduce((a, b) => a + b) / 7)));
    assert.deepEqual(roundTrip(plan, ds.id), plan.loads);
  }
});

test('the guard taper shares the 206 AU first day and all decimal targets', () => {
  const plan = new PlanSession();
  plan.ensure(guard.id, guard.loads);
  assert.equal(plan.loads[0], 298);
  plan.optimize(guard.id, guard.loads, { ruleBasedOnly: true, modelGated: false });
  assert.equal(plan.snapshot(guard.id).t, 1);
  assert.deepEqual(roundTrip(plan, guard.id), [206, 278.1, 368.6, 368.6, 368.6, 368.6, 368.6]);
});

test('composer, numeric edits, and optimizer use the last committed values', () => {
  const plan = new PlanSession();
  for (const ds of roster) {
    const overload = buildPreset('overload', ds.loads);
    const adjusted = optimizeToCeiling(ds.loads, overload).loads;
    plan.replaceWeek(ds.id, adjusted);
    assert.deepEqual(roundTrip(plan, ds.id), adjusted);
    plan.edit(0, 111.1);
    assert.deepEqual(roundTrip(plan, ds.id), [111.1, ...adjusted.slice(1)]);
    plan.optimize(ds.id, ds.loads, { ruleBasedOnly: true, modelGated: false });
    plan.replaceWeek(ds.id, overload);
    assert.equal(plan.suggestion, null);
    assert.equal(plan.snapshot(ds.id).t, 0);
    assert.deepEqual(roundTrip(plan, ds.id), overload);
  }
});

test('switching before the first render cannot apply a received week to a teammate', () => {
  const plan = new PlanSession();
  plan.replaceWeek(guard.id, Array(7).fill(123));
  assert.equal(plan.snapshot('soccer-mid'), null);
  plan.selectAthlete('soccer-mid');
  assert.equal(plan.snapshot(guard.id), null);
  plan.ensure('soccer-mid', Array(40).fill(45));
  assert.deepEqual(plan.loads, Array(7).fill(45));
});

test('snapshots and incoming arrays cannot mutate the committed plan', () => {
  const plan = new PlanSession();
  const week = Array(7).fill(20);
  plan.replaceWeek(guard.id, week);
  week[0] = 99;
  plan.snapshot(guard.id).l[1] = 42;
  assert.deepEqual(plan.loads, Array(7).fill(20));
});

test('invalid weeks fail atomically', () => {
  const plan = new PlanSession();
  plan.replaceWeek(guard.id, Array(7).fill(10));
  for (const bad of [null, [], Array(7), ...[-1, NaN, Infinity, '7'].map((x) => Array(7).fill(x))]) {
    assert.throws(() => plan.replaceWeek('other', bad), RangeError);
    assert.deepEqual(plan.snapshot(guard.id).l, Array(7).fill(10));
  }
});

test('strict 1.30 and 1.50 cutoffs use the correct matched denominators', () => {
  assert.deepEqual(weeklyAlertCounts(), [
    { above: 1.3, flaggedDays: 10375, flaggedEvents: 156, flaggedWithoutEvent: 10219,
      missedEvents: 395, flagRate: 10375 / 39374, eventCoverage: 156 / 551 },
    { above: 1.5, flaggedDays: 6677, flaggedEvents: 107, flaggedWithoutEvent: 6570,
      missedEvents: 444, flagRate: 6677 / 39374, eventCoverage: 107 / 551 },
  ]);
});

test('the alert comparison is derived from the supplied counts and handles zero events', () => {
  const s = structuredClone(REAL_RUNNERS_SUMMARY);
  s.matchedComparison.events = 0;
  s.matchedComparison.eventDays = 4;
  for (const band of s.acwrBands) Object.assign(band, { count: 1, injuries: 0 });
  const [low, high] = weeklyAlertCounts(s);
  assert.equal(low.flagRate, 0.5);
  assert.equal(high.flagRate, 0.25);
  assert.equal(low.eventCoverage, null);
  assert.equal(high.missedEvents, 0);
});

test('out-of-order, impossible and mismatched band counts cannot silently produce alerts', () => {
  for (const change of [
    (s) => s.acwrBands.reverse(),
    (s) => { s.acwrBands[1].injuries = -1; },
    (s) => { s.acwrBands[3].injuries = 7000; },
    (s) => { s.matchedComparison.eventDays = s.totalRows; },
    (s) => { s.matchedComparison.events = s.totalInjuries; },
  ]) {
    const s = structuredClone(REAL_RUNNERS_SUMMARY);
    change(s);
    assert.throws(() => weeklyAlertCounts(s), /eligible event-days/);
  }
});

test('the exported comparison is covered by both evidence checksums', () => {
  const pack = buildEvidencePack();
  const alerts = pack.realRunnerBenchmark.weeklyDistanceAlerts;
  assert.deepEqual(alerts.counts, weeklyAlertCounts());
  assert.deepEqual(verifyEvidencePack(pack), { fnv1aOk: true, sha256Ok: true });
  alerts.counts[0].missedEvents++;
  assert.deepEqual(verifyEvidencePack(pack), { fnv1aOk: false, sha256Ok: false });
});
