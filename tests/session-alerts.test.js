import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sessionCheck } from '../js/ui/session-check.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import { computeSafeDailyLoadCeiling } from '../js/engine/optimizer.js';
import { alertRateContrast } from '../scripts/build-real-runners.mjs';
import { REAL_RUNNERS_SUMMARY as data } from '../js/data/real-runners-summary.js';
import { buildEvidencePack, verifyEvidencePack, weeklyAlertCounts } from '../js/engine/evidence-pack.js';

const athlete = (safeCeiling) => ({ zone: 'danger', limit: { withinTarget: true, safeCeiling } });

test('guard preview translates the real demo cap into a whole-minute correction', () => {
  const { loads } = getAllDatasets().find((ds) => ds.id === 'bball-guard');
  const [limit] = computeSafeDailyLoadCeiling(loads, { days: 1, ruleBasedOnly: true }).ceilings;
  const lead = { zone: 'danger', limit };
  const before = structuredClone(lead);
  const result = sessionCheck(lead, 45, 5);
  assert.equal(result.load, 225);
  assert.equal(result.remaining, -19);
  assert.match(result.message, /Trim 4 min to 41 min \(205 AU\)/);
  assert.equal(sessionCheck(lead, 41, 5).remaining, 1);
  assert.deepEqual(lead, before);
});

test('fractional caps round down and a matching load requires no cut', () => {
  assert.match(sessionCheck(athlete(200.9), 40, 5).message, /exactly/);
  assert.equal(sessionCheck(athlete(200.9), 41, 5).remaining, -5);
  assert.match(sessionCheck(athlete(2), 10, 3).message, /Even one minute/);
});

test('no session suggestion for rest, unknown readings, missing caps or gaps', () => {
  for (const lead of [null, athlete(0.9), athlete(null), athlete(Infinity),
    { ...athlete(200), zone: 'unknown' },
    { limit: { withinTarget: false, safeCeiling: 200 } },
    { limit: { withinTarget: true, safeCeiling: 200, gaps: [{}] } }]) {
    assert.equal(sessionCheck(lead, 40, 5), null);
  }
});

test('invalid minutes or effort never produce a load or retain a previous result', () => {
  for (const args of [[NaN, 5], [0, 5], [1.5, 5], [1441, 5], [10, 0], [10, 11], [10, 3.2]]) {
    assert.deepEqual(Object.keys(sessionCheck(athlete(200), ...args)), ['message']);
  }
  assert.equal(sessionCheck(athlete(200), 1440, 10).load, 14400);
});

test('a correction fits at every effort and one more minute exceeds the displayed limit', () => {
  for (let effort = 1; effort <= 10; effort++) {
    const cap = athlete(206.8);
    const minutes = Math.floor(206 / effort);
    assert.ok(sessionCheck(cap, minutes, effort).remaining >= 0);
    assert.ok(sessionCheck(cap, minutes + 1, effort).remaining < 0);
  }
});

test('both arms resample the same whole runners, preserving paired responses', () => {
  // Runner A has an event on both days, B on neither. Independent draws
  // or row resampling would introduce a spurious difference.
  const args = [[1.31, 1.3, 1.7, 1.2], [1, 1, 0, 0], ['a', 'a', 'b', 'b'], 1.3];
  assert.deepEqual(alertRateContrast(...args), {
    above: 1.3, flaggedRate: 0.5, unflaggedRate: 0.5, difference: 0,
    resamples: 2000, ci95Low: 0, ci95High: 0,
  });
});

test('strict cutoffs pool days, preserve negative differences and exclude empty draws', () => {
  const args = [[1.5, 1.6, 1.7, 1.8], [1, 0, 0, 1], ['a', 'b', 'b', 'c'], 1.5];
  const r = alertRateContrast(...args);
  assert.equal(r.flaggedRate, 1 / 3);
  assert.equal(r.unflaggedRate, 1);
  assert.equal(r.difference, 1 / 3 - 1);
  assert.equal(r.ci95Low, -1);
  assert.equal(r.ci95High, 0);
  assert.ok(r.resamples > 0 && r.resamples < 2000);
  assert.deepEqual(alertRateContrast(...args), r);
});

test('invalid source rows or a missing arm fail the rebuild', () => {
  assert.throws(() => alertRateContrast([1], [0], [], 1.3), /paired sample/);
  assert.throws(() => alertRateContrast([1], [2], ['a'], 1.3), /observation/);
  assert.throws(() => alertRateContrast([1], [1], ['a'], 1.3), /unflagged/);
});

test('new rate denominators and the cost of changing cutoffs match the CC0 bands', () => {
  const counts = weeklyAlertCounts();
  assert.equal(counts[0].flaggedDays - counts[1].flaggedDays, 3698);
  assert.equal(counts[1].missedEvents - counts[0].missedEvents, 49);
  for (const a of counts) {
    const r = data.alertRateContrasts.find((x) => x.above === a.above);
    assert.equal(r.flaggedRate, a.flaggedEvents / a.flaggedDays);
    assert.equal(r.unflaggedRate, a.missedEvents / (39374 - a.flaggedDays));
    assert.equal(r.difference, r.flaggedRate - r.unflaggedRate);
    assert.equal(r.resamples, 2000);
  }
});

test('both runner bootstrap intervals cross zero on the common per-1000 scale', () => {
  assert.deepEqual(data.alertRateContrasts.map((r) =>
    [r.ci95Low, r.difference, r.ci95High].map((v) => (1000 * v).toFixed(1))),
  [['-1.2', '1.4', '4.4'], ['-1.2', '2.4', '6.6']]);
});

test('rate contrasts are independent copies protected by both evidence checksums', () => {
  const pack = buildEvidencePack();
  const rows = pack.realRunnerBenchmark.weeklyDistanceAlerts.rateContrasts;
  assert.deepEqual(rows, data.alertRateContrasts);
  assert.deepEqual(verifyEvidencePack(pack), { fnv1aOk: true, sha256Ok: true });
  rows[0].ci95Low = 0;
  assert.ok(data.alertRateContrasts[0].ci95Low < 0);
  assert.deepEqual(verifyEvidencePack(pack), { fnv1aOk: false, sha256Ok: false });
});

test('the offline session preview and named benchmark target are wired into the board', () => {
  const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  assert.match(read('sw.js'), /'js\/ui\/session-check.js'/);
  assert.match(read('index.html'), /<output [^>]*for="session-minutes session-effort"/);
  assert.match(read('index.html'), /<h2 id="benchmark-title">/);
  assert.match(read('js/main.js'), /\$\('benchmark-title'\)/);
  assert.match(read('css/styles.css'), /#benchmark-title\s*\{\s*scroll-margin-top:/);
});
