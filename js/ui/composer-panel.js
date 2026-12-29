/**
 * Next-7-Day Load Composer panel (v28)
 *
 * Owns the composer's own plan, separate from the What-If plan that share
 * links and the print sheet read. Presets are compared with the Current Plan;
 * Auto-Optimize is compared with whatever plan was on screen when it was
 * pressed, so the chart always shows before and after.
 */

import {
  COMPOSER_PRESETS, planLimits, evaluatePlan, optimizeToCeiling, buildPreset, composerMax,
  planWeekdays, bandsOverlap,
} from '../load-composer.js';
import { renderComposerChart } from '../charts/composer-chart.js';
import { REAL_RUNNERS_SUMMARY } from '../data/real-runners-summary.js';

const FLATTEN_MS = 700;
const ARROW = ' \u2192 ';

const $ = (id) => document.getElementById(id);
const au = (v) => Math.floor(v + 1e-9).toLocaleString('en-US');
const ratio = (v) => (v === null ? 'N/A' : v.toFixed(2));
const change = (a, b) => (a === b ? b : `${a}${ARROW}${b}`);

export class ComposerPanel {
  constructor() {
    this.dataset = null;
    this.frame = 0;
    this.pendingLoads = null;
    this.sliders = [...document.querySelectorAll('.composer-slider')];
    this.presetButtons = [...document.querySelectorAll('.composer-preset')];

    this.sliders.forEach((slider, i) => {
      slider.addEventListener('input', () => {
        this.stopAnimation();
        this.loads = this.loads.map((l, j) => (j === i ? Number(slider.value) : l));
        this.preset = null;
        this.optimized = null;
        this.paint(this.loads);
      });
      // Announce once per committed change, not on every pixel of a drag.
      slider.addEventListener('change', () => this.announce());
    });
    this.presetButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.applyPreset(btn.dataset.preset));
    });
    $('composer-optimize').addEventListener('click', () => this.optimize());
    // The chart is drawn at its container's pixel width.
    window.addEventListener('resize', () => {
      if (this.dataset && !$('panel-optimizer').hidden) this.paint(this.shown);
    }, { passive: true });
  }

  /** Draw for a dataset. A different dataset object starts a fresh plan. */
  render(dataset) {
    this.stopAnimation();
    if (this.dataset !== dataset) {
      this.dataset = dataset;
      this.limits = planLimits(dataset.loads);
      this.weekdays = planWeekdays(dataset.dates?.at(-1));
      // P0-3 (v29): when a shared #plan= hash was applied before the composer
      // first rendered, use the shared loads instead of the default preset.
      this.loads = Array.isArray(this.pendingLoads) && this.pendingLoads.length === 7
        ? this.pendingLoads.slice()
        : buildPreset('current', dataset.loads, this.limits);
      this.pendingLoads = null;
      this.preset = null;
      this.optimized = null;
      this.setBaseline(buildPreset('current', dataset.loads, this.limits), COMPOSER_PRESETS.current.label);
      this.max = composerMax(dataset.loads, this.limits);
      this.sliders.forEach((slider, i) => {
        slider.max = this.max;
        $(`composer-label-${i}`).textContent = this.dayName(i);
      });
    }
    this.paint(this.loads);
    this.announce();
  }

  /** Queue loads to use on the next render (for shared #plan= restoration). */
  setPendingLoads(loads) {
    this.pendingLoads = Array.isArray(loads) ? loads.slice() : null;
  }

  dayName(i) {
    return this.weekdays[i] ? `Day ${i + 1} (${this.weekdays[i]})` : `Day ${i + 1}`;
  }

  setBaseline(loads, name) {
    this.baselineName = name;
    this.baseline = evaluatePlan(this.dataset.loads, loads, this.limits);
  }

  applyPreset(id) {
    const { loads } = this.dataset;
    this.preset = id;
    this.optimized = null;
    this.setBaseline(buildPreset('current', loads, this.limits), COMPOSER_PRESETS.current.label);
    this.moveTo(buildPreset(id, loads, this.limits));
  }

  optimize() {
    const result = optimizeToCeiling(this.dataset.loads, this.loads, this.limits);
    if (result.changed) {
      const name = this.preset ? COMPOSER_PRESETS[this.preset].label : 'Your plan';
      this.setBaseline(this.loads, `${name} before Auto-Optimize`);
      this.preset = null;
    }
    this.optimized = result;
    this.moveTo(result.loads);
  }

  stopAnimation() {
    cancelAnimationFrame(this.frame);
  }

  /** Move the sliders to a new plan. Every frame is a real engine run. */
  moveTo(next) {
    this.stopAnimation();
    const from = this.shown;
    this.loads = next;
    this.announce();
    const still = document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still || from.every((l, i) => l === next[i])) {
      this.paint(next);
      return;
    }
    let start = null;
    const step = (now) => {
      start ??= now;
      const t = Math.min(1, (now - start) / FLATTEN_MS);
      const eased = 1 - (1 - t) ** 3;
      this.paint(t === 1 ? next : from.map((l, i) => Math.round(l + (next[i] - l) * eased)));
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Refresh sliders, readings and chart. Never rebuilds the inputs. */
  paint(loads) {
    this.shown = loads;
    const plan = evaluatePlan(this.dataset.loads, loads, this.limits);

    plan.days.forEach((d, i) => {
      const slider = this.sliders[i];
      const cell = slider.closest('.composer-day');
      const cap = d.reachable ? `${au(d.ceiling)} AU` : 'full rest';
      slider.value = d.load;
      slider.setAttribute('aria-valuetext',
        `${au(d.load)} AU, ceiling ${cap}, projected ACWR ${ratio(d.acwr)}${d.over ? ', over the safe ceiling' : ''}`);
      $(`composer-load-${i}`).textContent = au(d.load);
      $(`composer-cap-${i}`).textContent = d.reachable ? `max ${au(d.ceiling)}` : 'rest';
      cell.classList.toggle('over', d.over);
      cell.style.setProperty('--cap', Math.min(1, d.ceiling / this.max));
    });
    this.presetButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.preset === this.preset));
    });

    this.paintDeltas(plan);
    $('composer-legend-baseline').textContent = this.baselineName;
    renderComposerChart($('composer-chart'), {
      baseline: this.baseline,
      adjusted: plan,
      startACWR: this.limits.startACWR,
      labels: loads.map((_, i) => this.weekdays[i] || `D${i + 1}`),
      baselineName: this.baselineName,
      compact: window.matchMedia('(max-width: 640px)').matches,
    });
  }

  paintDeltas(plan) {
    const base = this.baseline;
    const set = (id, value, detail) => {
      $(`composer-${id}`).textContent = value;
      $(`composer-${id}-detail`).textContent = detail;
    };

    set('peak', change(ratio(base.peakACWR), ratio(plan.peakACWR)),
      plan.peakDay ? `on ${this.dayName(plan.peakDay - 1)}` : 'no load to project');

    set('days', change(String(base.daysOver), String(plan.daysOver)),
      `above ACWR 1.5: ${change(String(base.highRiskDays), String(plan.highRiskDays))}`);

    set('kept', base.total > 0 ? `${Math.round((plan.total / base.total) * 100)}%` : 'N/A',
      `${change(au(base.total), au(plan.total))} AU. Day 7 monotony ${change(base.monotony.toFixed(1), plan.monotony.toFixed(1))}${plan.monotony > 2 ? ', above 2 is repetitive' : ''}. Monotony is capped at 10 (Foster 1998 mean/SD ratio).`);

    // Neutral on purpose: the bands are descriptive and do not separate.
    // P1-5 (v29): marginal CI overlap cannot test a paired difference. Report
    // overlap descriptively without inferring "no clear difference".
    if (base.band && plan.band) {
      const pct = (v) => `${(v * 100).toFixed(2)}%`;
      const reading = (b) => `${pct(b.rate)} [${pct(b.clusterCi95Low)}, ${pct(b.clusterCi95High)}]`;
      const same = base.band === plan.band;
      set('cohort', change(base.band.label, plan.band.label),
        `${same ? reading(plan.band) : `${reading(base.band)}${ARROW}${reading(plan.band)}`} of event-days had an injury.${
          same ? '' : bandsOverlap(base.band, plan.band) ? ' The two marginal 95% intervals overlap; overlap of marginal intervals is descriptive only and does not by itself test whether the two band rates differ.'
            : ' The two marginal 95% intervals do not overlap.'}`);
    } else {
      set('cohort', 'N/A', 'no ACWR to look up');
    }
    for (const id of ['peak', 'days']) {
      const bad = id === 'peak' ? plan.peakACWR > 1.3 : plan.daysOver > 0;
      $(`composer-${id}`).className = `composer-delta-value ${bad ? 'danger' : 'sweet'}`;
    }
  }

  /** Plain-language verdict on the committed plan. This is the live region. */
  announce() {
    const plan = evaluatePlan(this.dataset.loads, this.loads, this.limits);
    const parts = [];
    if (this.optimized && !this.optimized.changed) {
      parts.push('Nothing to fix. This plan already sits inside every ceiling.');
    } else if (this.optimized) {
      const { removed, redistributed } = this.optimized;
      const dropped = removed - redistributed;
      parts.push(`Auto-Optimize took ${au(removed)} AU off days over the ceiling${
        redistributed ? ` and moved ${au(redistributed)} AU of it to lighter days` : ''}.${
        dropped && redistributed ? ` The other ${au(dropped)} AU is dropped.` : ''}`);
      if (dropped) {
        parts.push(this.limits.ruleCaps.isPostSpike
          ? 'No day can take more without breaking a ceiling, the 35% daily ramp or the weekly total that apply after a spike.'
          : 'No day can take more without pushing that day or a later one over its ceiling.');
      }
    } else if (this.preset) {
      parts.push(COMPOSER_PRESETS[this.preset].description ?? '');
    }

    if (plan.daysOver > 0) {
      const worst = plan.days.reduce((a, d) => (d.load - d.ceiling > a.load - a.ceiling ? d : a));
      parts.push(`${plan.daysOver} of 7 days over the safe ceiling, worst on ${this.dayName(worst.day - 1)} by ${au(worst.load - worst.ceiling)} AU.`);
    } else if (!this.optimized) {
      parts.push('Every day is inside the safe ceiling.');
    }
    const rest = plan.days.filter((d) => !d.reachable).map((d) => d.day);
    if (rest.length) parts.push(`No load brings ACWR to 1.30 on Day ${rest.join(', ')}, so full rest is the ceiling there.`);
    if (plan.overWeek && !plan.daysOver) parts.push('After a spike the week must also total less than the last one.');

    const status = $('composer-status');
    status.className = `optimizer-status ${plan.withinLimits ? 'sweet' : 'danger'}`;
    const text = parts.filter(Boolean).join(' ');
    if (status.textContent !== text) status.textContent = text;
  }
}

/** Fill the citation once, from the same summary the lookup uses. */
export function composerDisclosure() {
  const m = REAL_RUNNERS_SUMMARY.matchedComparison;
  return `Current Plan repeats the last 7 logged days. Each day's ceiling is the rule-based engine limit given the days before it in the adjusted plan: ACWR at or below 1.30, the personal cap and, after a spike, the pre-spike median. After a spike Auto-Optimize also limits each day to a 35% step up, like Auto-Suggest Taper; sliders and presets are not held to that. `
    + `The runner cohort is an observed association across ${m.runners} real runners and ${m.eventDays.toLocaleString('en-US')} event-days (doi:${REAL_RUNNERS_SUMMARY.source.doi}, CC0), with athlete-clustered bootstrap 95% intervals. `
    + `It is not this athlete's injury probability and not a causal effect. Its bands use an uncoupled weekly distance ratio (last week km / mean of prior 2 weeks km), so the EWMA peak is matched by cutoff only. `
    + `Whole-AU display: each day is floored individually for display, so the sum of displayed days can differ by up to 6 AU from the floored weekly total shown on the board.`;
}
