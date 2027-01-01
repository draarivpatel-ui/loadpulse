/**
 * LoadPulse v28: Next-7-Day Load Composer
 *
 * Checks the forward simulation against the closed-form EWMA recursion, the
 * live ceiling against the published ceiling table, the auto-optimizer's
 * constraints on demo and randomized seasons, the honesty of the runner
 * lookup, and the markup, chart and accessibility wiring.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COMPOSER_DAYS, COMPOSER_PRESETS, COMPOSER_PRESET_IDS, POST_SPIKE_RAMP,
  planLimits, evaluatePlan, optimizeToCeiling, buildPreset, composerMax,
  cohortBand, bandsOverlap, planWeekdays,
} from '../js/load-composer.js';
import { renderComposerChart, COMPOSER_GUTTER } from '../js/charts/composer-chart.js';
import { getAllDatasets, mulberry32 } from '../js/engine/datasets.js';
import { ewma, LAMBDA_ACUTE, LAMBDA_CHRONIC } from '../js/engine/ewma.js';
import { computeSafeDailyLoadCeiling, suggestTaper, validatePlan } from '../js/engine/optimizer.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const INDEX = read('index.html');
const MAIN = read('js/main.js');
const PANEL = read('js/ui/composer-panel.js');
const CSS = read('css/styles.css');
const SW = read('sw.js');

const datasets = getAllDatasets();
const guard = datasets.find((d) => d.id === 'bball-guard').loads;
const soccer = datasets.find((d) => d.id === 'soccer-mid').loads;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const RULES = { ruleBasedOnly: true, modelGated: false };

/** Seeded random seasons with quiet weeks, spikes and rest days. */
function randomCases(count, seed) {
  const rng = mulberry32(seed);
  return Array.from({ length: count }, () => {
    const scale = 80 + rng() * 700;
    const lastWeek = 0.2 + rng() * 2.2;
    const history = Array.from({ length: 28 + Math.floor(rng() * 90) }, () => Math.round(scale * (0.3 + rng() * 1.2)));
    for (let i = history.length - 7; i < history.length; i++) history[i] = Math.round(history[i] * lastWeek);
    const plan = Array.from({ length: 7 }, () => (rng() < 0.15 ? 0 : Math.round(scale * rng() * 3)));
    return { history, plan };
  });
}

/* ============================================================
   Forward simulation
   ============================================================ */

describe('composer: forward 7-day EWMA simulation', () => {
  test('daily ACWR matches the EWMA recursion written out by hand', () => {
    for (const { loads } of datasets) {
      const plan = buildPreset('overload', loads);
      let acute = ewma(loads, LAMBDA_ACUTE).at(-1);
      let chronic = ewma(loads, LAMBDA_CHRONIC).at(-1);
      evaluatePlan(loads, plan).days.forEach((d, i) => {
        acute = 0.25 * plan[i] + 0.75 * acute;
        chronic = (2 / 29) * plan[i] + (27 / 29) * chronic;
        assert.ok(Math.abs(d.acwr - acute / chronic) < 1e-12, `day ${i + 1}`);
      });
    }
  });

  test('more load on a day always raises that same day\'s ACWR', () => {
    for (const { history, plan } of randomCases(40, 1)) {
      for (let i = 0; i < 7; i++) {
        const more = plan.map((l, j) => (j === i ? l + 50 : l));
        const a = evaluatePlan(history, plan).days[i].acwr;
        const b = evaluatePlan(history, more).days[i].acwr;
        assert.ok(b > a, `day ${i + 1}: ${a} then ${b}`);
      }
    }
  });

  test('a change on one day never alters an earlier day', () => {
    const plan = buildPreset('current', guard);
    const later = plan.map((l, i) => (i === 4 ? 0 : l));
    const a = evaluatePlan(guard, plan).days;
    const b = evaluatePlan(guard, later).days;
    for (let i = 0; i < 4; i++) assert.deepEqual(a[i], b[i]);
    assert.notEqual(a[5].acwr, b[5].acwr);
  });

  test('dragging Day 3 and Day 4 down lowers the ACWR on both days', () => {
    const plan = buildPreset('overload', guard);
    const a = evaluatePlan(guard, plan);
    const b = evaluatePlan(guard, plan.map((l, i) => (i === 2 || i === 3 ? 200 : l)));
    assert.ok(b.days[2].acwr < a.days[2].acwr && b.days[3].acwr < a.days[3].acwr);
    assert.ok(b.peakACWR < a.peakACWR);
  });

  test('summary fields agree with the daily rows', () => {
    for (const { history, plan } of randomCases(30, 2)) {
      const e = evaluatePlan(history, plan);
      assert.equal(e.peakACWR, Math.max(...e.days.map((d) => d.acwr)));
      assert.equal(e.days[e.peakDay - 1].acwr, e.peakACWR);
      assert.equal(e.daysOver, e.days.filter((d) => d.load > d.ceiling + 1e-9).length);
      assert.equal(e.highRiskDays, e.days.filter((d) => d.acwr > 1.5).length);
      assert.equal(e.total, sum(plan));
    }
  });

  test('an all-zero log gives no ratio instead of NaN', () => {
    const e = evaluatePlan(new Array(40).fill(0), new Array(7).fill(0));
    assert.equal(e.peakACWR, null);
    assert.equal(e.peakDay, null);
    assert.equal(e.band, null);
    assert.equal(e.daysOver, 0);
    assert.ok(Number.isFinite(composerMax(new Array(40).fill(0))));
  });
});

/* ============================================================
   Live ceilings
   ============================================================ */

describe('composer: ceilings come from the engine', () => {
  test('training at the published ceilings reproduces the published table', () => {
    for (const { id, loads } of datasets) {
      const table = computeSafeDailyLoadCeiling(loads, { days: 7, ...RULES }).ceilings.map((c) => c.ceilingLoad);
      assert.deepEqual(evaluatePlan(loads, table).days.map((d) => d.ceiling), table, id);
      assert.equal(evaluatePlan(loads, table).daysOver, 0, id);
    }
  });

  test('the guard still reads 206 AU tomorrow and 368.6 AU after', () => {
    const table = computeSafeDailyLoadCeiling(guard, { days: 7, ...RULES }).ceilings.map((c) => c.ceilingLoad);
    assert.deepEqual(evaluatePlan(guard, table).days.map((d) => d.ceiling), [206, 368.6, 368.6, 368.6, 368.6, 368.6, 368.6]);
  });

  test('a day at its ceiling is inside the rules, one AU more is not', () => {
    for (const { loads } of datasets) {
      const cap = evaluatePlan(loads, new Array(7).fill(1)).days[0].ceiling;
      const at = (load) => evaluatePlan(loads, [load, 1, 1, 1, 1, 1, 1]).days[0];
      assert.equal(at(cap).over, false);
      assert.ok(at(cap).acwr <= 1.3);
      assert.equal(at(cap + 1).over, true);
    }
  });

  test('a day no load can rescue has a full-rest ceiling', () => {
    const spiked = [...new Array(60).fill(100), 900, 900, 900, 900];
    const [first] = evaluatePlan(spiked, new Array(7).fill(0)).days;
    assert.ok(first.acwr > 1.3, 'precondition: even rest stays above 1.30');
    assert.equal(first.reachable, false);
    assert.equal(first.ceiling, 0);
    assert.equal(first.over, false, 'resting is never over the ceiling');
  });
});

/* ============================================================
   Presets
   ============================================================ */

describe('composer: presets', () => {
  test('four presets, each 7 whole non-negative loads', () => {
    assert.deepEqual(COMPOSER_PRESET_IDS, ['current', 'taper', 'rampback', 'overload']);
    for (const { loads } of datasets) {
      for (const id of COMPOSER_PRESET_IDS) {
        const plan = buildPreset(id, loads);
        assert.equal(plan.length, COMPOSER_DAYS);
        assert.ok(plan.every((l) => Number.isInteger(l) && l > 0), `${id}: ${plan}`);
      }
    }
  });

  test('Current Plan repeats the last 7 logged days', () => {
    assert.deepEqual(buildPreset('current', guard), guard.slice(-7).map(Math.round));
  });

  test('Taper Limit cuts the peak by at least 25% and stays within limits on every athlete', () => {
    for (const { id, loads } of datasets) {
      const plan = buildPreset('taper', loads);
      assert.ok(Math.max(...plan) <= 0.75 * Math.max(...buildPreset('current', loads)), id);
      assert.equal(evaluatePlan(loads, plan).withinLimits, true, id);
    }
  });

  test('Ramp-Back never steps down and stays inside every ceiling', () => {
    for (const { id, loads } of datasets) {
      const plan = buildPreset('rampback', loads);
      for (let i = 1; i < 7; i++) assert.ok(plan[i] >= plan[i - 1], id);
      assert.ok(plan[6] > plan[0], id);
      assert.equal(evaluatePlan(loads, plan).withinLimits, true, id);
    }
  });

  test('Aggressive Overload trips the warning on every athlete, even after a shutdown', () => {
    for (const { id, loads } of datasets) {
      const e = evaluatePlan(loads, buildPreset('overload', loads));
      assert.ok(e.daysOver >= 4, `${id}: ${e.daysOver} days over`);
      assert.ok(e.peakACWR > 1.3, `${id}: peak ${e.peakACWR}`);
    }
  });

  test('the slider maximum covers every preset and every optimized plan', () => {
    for (const { loads } of datasets) {
      const max = composerMax(loads);
      for (const id of COMPOSER_PRESET_IDS) {
        const plan = buildPreset(id, loads);
        assert.ok(Math.max(...plan, ...optimizeToCeiling(loads, plan).loads) <= max);
      }
    }
  });

  test('an unknown preset throws', () => {
    assert.throws(() => buildPreset('nope', guard), /Unknown composer preset/);
  });
});

/* ============================================================
   Auto-Optimize
   ============================================================ */

describe('composer: Auto-Optimize to Daily Ceiling', () => {
  const cases = [
    ...datasets.flatMap((d) => COMPOSER_PRESET_IDS.map((id) => ({ history: d.loads, plan: buildPreset(id, d.loads) }))),
    ...randomCases(150, 7),
  ].map((c) => ({ ...c, limits: planLimits(c.history), result: optimizeToCeiling(c.history, c.plan) }));

  test('zero ceiling violations and zero rule breaks, always', () => {
    for (const { history, result } of cases) {
      const e = evaluatePlan(history, result.loads);
      assert.equal(e.daysOver, 0, `${result.loads}`);
      assert.equal(e.withinLimits, true, `${result.loads}`);
      for (const d of e.days) assert.ok(d.load === 0 || d.acwr <= 1.3, `ACWR ${d.acwr}`);
    }
  });

  test('never adds load: the output total is at most the input total', () => {
    for (const { plan, result } of cases) assert.ok(sum(result.loads) <= sum(plan));
  });

  test('volume balances exactly: input - removed + redistributed = output', () => {
    for (const { plan, result } of cases) {
      assert.equal(sum(plan) - result.removed + result.redistributed, sum(result.loads));
      assert.ok(result.redistributed <= result.removed);
    }
  });

  test('loads stay whole, non-negative and seven long', () => {
    for (const { result } of cases) {
      assert.equal(result.loads.length, 7);
      assert.ok(result.loads.every((l) => Number.isInteger(l) && l >= 0));
    }
  });

  test('dropped volume truly fits nowhere: no day can take one more AU', () => {
    for (const { history, plan, limits, result } of cases) {
      if (!result.changed || sum(result.loads) >= Math.min(sum(plan), limits.weekLimit - 1)) continue;
      for (let i = 0; i < 7; i++) {
        const more = result.loads.map((l, j) => (j === i ? l + 1 : l));
        const ramped = limits.ruleCaps.isPostSpike && i > 0
          && more[i] > Math.max(more[i - 1], limits.base * 0.3) * (1 + POST_SPIKE_RAMP);
        assert.ok(ramped || !evaluatePlan(history, more, limits).withinLimits, `day ${i + 1} of ${result.loads}`);
      }
    }
  });

  test('running it twice changes nothing', () => {
    for (const { history, result } of cases) {
      const again = optimizeToCeiling(history, result.loads);
      assert.equal(again.changed, false);
      assert.deepEqual(again.loads, result.loads);
    }
  });

  test('a plan already inside the limits is left alone', () => {
    const plan = buildPreset('current', soccer);
    assert.deepEqual(optimizeToCeiling(soccer, plan), { loads: plan, changed: false, removed: 0, redistributed: 0 });
  });

  test('it is deterministic and does not mutate its inputs', () => {
    const plan = Object.freeze(buildPreset('overload', soccer));
    const history = Object.freeze([...soccer]);
    assert.deepEqual(optimizeToCeiling(history, plan), optimizeToCeiling(history, plan));
  });

  test('removed volume moves to lighter recovery days when there is room', () => {
    const plan = [100, 1300, 100, 100, 100, 100, 100];
    const { loads, removed, redistributed } = optimizeToCeiling(soccer, plan);
    assert.ok(loads[1] < 1300);
    assert.ok(redistributed > 0 && redistributed === removed, 'all of it fits on the light days');
    assert.ok(loads.filter((l, i) => i !== 1 && l > 100).length >= 3, `${loads}`);
  });

  test('after a spike the week totals strictly less than the last one', () => {
    for (const { limits, result } of cases) {
      if (limits.ruleCaps.isPostSpike) assert.ok(sum(result.loads) < limits.weekLimit);
    }
  });

  test('the weekly limit binds on its own when a single huge day caused the spike', () => {
    const history = [...new Array(60).fill(400), 0, 0, 0, 0, 0, 0, 2000];
    const plan = new Array(7).fill(400);
    const limits = planLimits(history);
    assert.equal(limits.weekLimit, 2000);
    // Capping days alone still leaves a week at or above the last one.
    const capped = computeSafeDailyLoadCeiling(history, { days: 7, ...RULES }).ceilings;
    assert.ok(sum(capped.map((c) => c.ceilingLoad)) > 2000, 'precondition');
    const { loads } = optimizeToCeiling(history, plan);
    assert.ok(sum(loads) < 2000, `${sum(loads)} AU`);
    assert.deepEqual(validatePlan(history, loads, { limits: RULES }).violations, []);
  });

  test('the rules it obeys are the planner\'s own rules', () => {
    for (const { id, loads } of datasets) {
      for (const preset of COMPOSER_PRESET_IDS) {
        const out = optimizeToCeiling(loads, buildPreset(preset, loads)).loads;
        assert.deepEqual(validatePlan(loads, out, { limits: RULES }).violations, [], `${id} ${preset}`);
      }
    }
  });

  test('on the guard it agrees with Auto-Suggest Taper and lands at ACWR 0.84', () => {
    const { loads } = optimizeToCeiling(guard, buildPreset('current', guard));
    const taper = suggestTaper(guard, { days: 7, limits: RULES }).plan.map((p) => Math.floor(p.suggestedLoad));
    assert.deepEqual(loads, taper);
    assert.deepEqual(loads, [206, 278, 368, 368, 368, 368, 368]);
    assert.equal(evaluatePlan(guard, loads).days[6].acwr.toFixed(2), '0.84');
    // Day 2 holds 278 AU under a 368 AU ceiling because of the ramp, so the
    // panel must name the ramp and never claim that no day has room.
    assert.ok(evaluatePlan(guard, loads).days[1].ceiling > loads[1] + 1);
    assert.match(PANEL, /isPostSpike\s*\? 'No day can take more without breaking a ceiling, the 35% daily ramp/);
    assert.match(PANEL, /After a spike Auto-Optimize also limits each day to a 35% step up/);
    assert.doesNotMatch(PANEL, /has room for it|fits nowhere/);
  });
});

/* ============================================================
   Runner cohort lookup
   ============================================================ */

describe('composer: runner cohort lookup stays honest', () => {
  test('band edges use exact closed-open boundaries, exactly like the benchmark build script', () => {
    const at = (v) => cohortBand(v).label;
    // P1-5: exact boundaries are r < 0.8, 0.8 <= r <= 1.3, 1.3 < r <= 1.5, r > 1.5.
    // 1.3 belongs to 0.8-1.3 (closed upper edge); 1.5 belongs to 1.3-1.5.
    assert.deepEqual([0, 0.79, 0.8, 1.29, 1.3, 1.49, 1.5, 3].map(at),
      ['<0.8', '<0.8', '0.8-1.3', '0.8-1.3', '0.8-1.3', '1.3-1.5', '1.3-1.5', '>1.5']);
    assert.equal(cohortBand(null), null);
    assert.equal(cohortBand(NaN), null);
    assert.equal(cohortBand(Infinity), null);
  });

  test('band edges: adjacent floats around each boundary classify correctly', () => {
    const at = (v) => cohortBand(v).label;
    const eps = 1e-12;
    // Around 0.8
    assert.equal(at(0.8 - eps), '<0.8');
    assert.equal(at(0.8), '0.8-1.3');
    assert.equal(at(0.8 + eps), '0.8-1.3');
    // Around 1.3
    assert.equal(at(1.3 - eps), '0.8-1.3');
    assert.equal(at(1.3), '0.8-1.3');
    assert.equal(at(1.3 + eps), '1.3-1.5');
    // Around 1.5
    assert.equal(at(1.5 - eps), '1.3-1.5');
    assert.equal(at(1.5), '1.3-1.5');
    assert.equal(at(1.5 + eps), '>1.5');
  });

  test('the lookup returns the published rows, not copies or estimates', () => {
    for (const v of [0.5, 1, 1.4, 2]) assert.ok(REAL_RUNNERS_SUMMARY.acwrBands.includes(cohortBand(v)));
  });

  test('every pair of bands overlaps, which is what the panel tells the coach', () => {
    const bands = REAL_RUNNERS_SUMMARY.acwrBands;
    for (const a of bands) for (const b of bands) assert.equal(bandsOverlap(a, b), true, `${a.label} ${b.label}`);
    assert.equal(bandsOverlap(
      { clusterCi95Low: 0, clusterCi95High: 0.1 }, { clusterCi95Low: 0.2, clusterCi95High: 0.3 }), false);
  });

  test('the disclosure says association, not probability, and names the ratio mismatch', () => {
    assert.match(PANEL, /observed association/);
    assert.match(PANEL, /not this athlete's injury probability and not a causal effect/);
    assert.match(PANEL, /uncoupled weekly distance ratio/);
    assert.match(PANEL, /source\.doi/);
    assert.equal(REAL_RUNNERS_SUMMARY.source.doi, '10.34894/UWU9PV');
  });

  test('the cohort reading is never coloured good or bad', () => {
    assert.match(PANEL, /for \(const id of \['peak', 'days'\]\)/);
    assert.doesNotMatch(PANEL, /composer-cohort'\)\.className/);
    assert.doesNotMatch(PANEL + INDEX, /risk (reduced|avoided|reduction)/i);
  });
});

/* ============================================================
   Chart, with a minimal stand-in document
   ============================================================ */

describe('composer: SVG chart', () => {
  function draw(plan, opts = {}) {
    const nodes = [];
    const make = (tag) => {
      const node = { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; }, appendChild() {} };
      nodes.push(node);
      return node;
    };
    const saved = globalThis.document;
    globalThis.document = { createElementNS: (_, tag) => make(tag) };
    let mounted = 0;
    try {
      renderComposerChart({ clientWidth: opts.width ?? 1232, replaceChildren: () => { mounted++; } }, {
        baseline: evaluatePlan(guard, buildPreset('current', guard)),
        adjusted: evaluatePlan(guard, plan),
        startACWR: planLimits(guard).startACWR,
        labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        baselineName: 'Current Plan',
        compact: opts.compact,
      });
    } finally {
      globalThis.document = saved;
    }
    assert.equal(mounted, 1);
    return (role) => nodes.filter((n) => n.attrs['data-role'] === role || n.tag === role);
  }

  test('draws both trajectories, the safe band, 7 bars and 7 ceiling segments', () => {
    const get = draw(buildPreset('overload', guard));
    assert.equal(get('composer-line-baseline').length, 1);
    assert.equal(get('composer-line-adjusted').length, 1);
    assert.equal(get('safe-zone-band').length, 1);
    assert.equal(get('adjusted-bar').length, 7);
    assert.equal(get('baseline-bar').length, 7);
    assert.equal(get('ceiling-line').length, 7);
  });

  test('plotted points and ceilings carry the engine values', () => {
    const plan = buildPreset('overload', guard);
    const get = draw(plan);
    const { days } = evaluatePlan(guard, plan);
    assert.deepEqual(get('composer-dot').map((n) => n.attrs['data-acwr']), days.map((d) => d.acwr.toFixed(4)));
    assert.deepEqual(get('ceiling-line').map((n) => n.attrs['data-ceiling']), days.map((d) => d.ceiling));
  });

  test('over-ceiling days are marked in words as well as colour, and clear once optimized', () => {
    const plan = buildPreset('overload', guard);
    const words = (get) => get('text').filter((n) => n.textContent === 'over').length;
    const before = draw(plan);
    const after = draw(optimizeToCeiling(guard, plan).loads);
    assert.equal(words(before), 7);
    assert.equal(words(after), 0);
    assert.equal(after('adjusted-bar').filter((n) => n.attrs['data-over']).length, 0);
    assert.notEqual(before('composer-line-adjusted')[0].attrs.points, after('composer-line-adjusted')[0].attrs.points);
  });

  test('a bar over its ceiling is drawn taller than the ceiling line', () => {
    const get = draw(buildPreset('overload', guard));
    get('adjusted-bar').forEach((bar, i) => assert.ok(bar.attrs.y < get('ceiling-line')[i].attrs.y1));
  });

  test('has a text alternative and fits its container width', () => {
    for (const width of [358, 1232]) {
      const get = draw(buildPreset('current', guard), { width, compact: width < 640 });
      const [svg] = get('svg');
      assert.equal(svg.attrs.role, 'img');
      assert.match(svg.attrs['aria-label'], /Adjusted plan: peak ACWR 1\.39, 7 days over/);
      assert.ok(svg.attrs.viewBox.startsWith(`0 0 ${width} `));
      for (const n of get('text')) assert.ok(n.attrs.x >= 0 && n.attrs.x <= width);
    }
  });
});

/* ============================================================
   Markup, accessibility and app wiring
   ============================================================ */

describe('composer: markup and wiring', () => {
  const card = INDEX.slice(INDEX.indexOf('id="composer-card"'), INDEX.indexOf('id="taper-sim-card"'));

  test('sits in the Taper Planner after the What-If card, with no new tab', () => {
    const planner = INDEX.indexOf('id="panel-optimizer"');
    const order = ['id="optimizer-plan"', 'id="composer-card"', 'id="taper-sim-card"', 'id="rtp-card"', 'id="panel-compare"']
      .map((s) => INDEX.indexOf(s));
    assert.ok(order.every((v, i) => v > (i ? order[i - 1] : planner)));
    assert.equal((INDEX.match(/role="tab" aria-selected="(true|false)" data-tab=/g) || []).length, 8);
  });

  test('seven native range sliders, each with its own label', () => {
    for (let i = 0; i < 7; i++) {
      assert.ok(card.includes(`for="composer-slider-${i}"`));
      assert.ok(card.includes(`type="range" class="composer-slider" id="composer-slider-${i}"`));
    }
    assert.equal((card.match(/type="range"/g) || []).length, 7);
    assert.ok(PANEL.includes("setAttribute('aria-valuetext'"));
  });

  test('preset buttons match the presets and expose their pressed state', () => {
    const buttons = [...card.matchAll(/data-preset="(\w+)" aria-pressed="(true|false)">([^<]+)</g)];
    assert.deepEqual(buttons.map((b) => b[1]), COMPOSER_PRESET_IDS);
    assert.deepEqual(buttons.map((b) => b[3]), COMPOSER_PRESET_IDS.map((id) => COMPOSER_PRESETS[id].label));
    assert.deepEqual(buttons.map((b) => b[2]), ['true', 'false', 'false', 'false']);
    assert.ok(card.includes('Auto-Optimize to Daily Ceiling'));
  });

  test('one polite live region, updated on committed changes rather than each drag step', () => {
    assert.equal((card.match(/aria-live/g) || []).length, 1);
    assert.match(PANEL, /addEventListener\('change', \(\) => this\.announce\(\)\)/);
    const onInput = PANEL.slice(PANEL.indexOf("'input'"), PANEL.indexOf("'change'"));
    assert.ok(!onInput.includes('announce'));
  });

  test('dragging updates readings in place and never rebuilds the sliders', () => {
    assert.ok(!PANEL.includes('innerHTML'));
    assert.ok(!PANEL.includes('createElement'));
  });

  test('reduced motion skips the flatten animation', () => {
    assert.ok(PANEL.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
  });

  test('the composer renders the committed week and reports edits through the planner callback', () => {
    assert.ok(PANEL.includes('this.onEdit(this.dataset, next)'));
    assert.ok(MAIN.includes('state.plan.replaceWeek(dataset.id, loads)'));
    assert.ok(MAIN.includes('state.composer.render(ds, state.plan.loads);'));
    assert.ok(PANEL.includes('this.dataset !== dataset'), 'a second upload must not inherit the first plan');
  });

  test('the overview button names the athlete and opens the composer', () => {
    assert.ok(INDEX.includes('id="compose-btn"'));
    assert.ok(MAIN.includes('Compose Next 7 Days: ${ds.name}'));
    assert.match(MAIN, /\$\('compose-btn'\)\.addEventListener\('click', openComposer\)/);
  });

  test('phones get full-width horizontal sliders and no fixed-width chart', () => {
    assert.ok(!card.includes('chart-tall'));
    const phone = CSS.slice(CSS.indexOf('@media (max-width: 640px)'));
    assert.ok(phone.includes('writing-mode: horizontal-tb'));
    assert.ok(phone.includes('height: 44px'));
    assert.ok(CSS.includes(`padding-left: ${COMPOSER_GUTTER}px`), 'slider columns share the chart gutter');
  });

  test('the service worker precaches all three new modules', () => {
    for (const f of ['js/load-composer.js', 'js/charts/composer-chart.js', 'js/ui/composer-panel.js']) {
      assert.ok(SW.includes(`'${f}'`), f);
    }
  });

  test('every precached file exists on disk', () => {
    const files = [...SW.slice(SW.indexOf('const ASSETS'), SW.indexOf('];')).matchAll(/^ {2}'([^']+)'/gm)].map((m) => m[1]);
    assert.equal(files.length, 36);
    assert.equal(new Set(files).size, files.length);
    for (const f of files) if (f !== './') assert.ok(read(f).length > 0, f);
  });

  test('weekday labels continue from the last logged date', () => {
    assert.deepEqual(planWeekdays('2026-04-26'), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.deepEqual(planWeekdays(undefined), new Array(7).fill(''));
  });

  test('new files hold no em or en dashes and no absolute paths', () => {
    for (const f of ['js/load-composer.js', 'js/charts/composer-chart.js', 'js/ui/composer-panel.js', 'index.html', 'css/styles.css']) {
      const text = read(f);
      assert.ok(!/[\u2013\u2014]/.test(text), f);
      assert.ok(!text.includes('/Users' + '/'), f);
    }
  });
});
