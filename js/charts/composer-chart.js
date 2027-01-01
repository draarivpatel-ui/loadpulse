/**
 * Safe-DOM SVG chart for the Next-7-Day Load Composer (v28)
 *
 * Two lanes share the same day columns, because ACWR and AU are different
 * units: ACWR trajectories over the safe zone on top, daily load bars against
 * the live safe ceiling below. Drawn at the container's own pixel width so
 * labels stay readable on phones. Colours come from CSS classes, so a theme
 * switch needs no redraw. Zero innerHTML, zero external dependencies.
 */

import { acwrZone } from '../engine/ewma.js';

const NS = 'http://www.w3.org/2000/svg';
const ACWR_LANE = 134;
const LOAD_LANE = 76;
const TOP = 18;
const GAP = 12;
const FOOT = 22; // only on phones, where the slider row cannot label the columns

/** Left gutter in px. The slider row under the chart uses the same gutter. */
export const COMPOSER_GUTTER = 44;

function el(tag, attrs, parent, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object} opts.baseline - evaluatePlan() result
 * @param {object} opts.adjusted - evaluatePlan() result
 * @param {number|null} opts.startACWR - ACWR on the last logged day
 * @param {string[]} opts.labels - 7 column labels
 * @param {string} opts.baselineName - what the baseline plan is
 * @param {boolean} [opts.compact] - phone layout: day names go under the chart
 */
export function renderComposerChart(container, { baseline, adjusted, startACWR, labels, baselineName, compact = false }) {
  const W = Math.max(300, Math.round(container.clientWidth) || 800);
  const H = TOP + ACWR_LANE + GAP + LOAD_LANE + (compact ? FOOT : 4);
  const col = (W - COMPOSER_GUTTER) / 8; // today plus 7 planned days
  const x = (i) => COMPOSER_GUTTER + col * (i + 0.5); // 0 = today, 1..7 = plan
  const right = W;

  const ratio = (v) => (v === null ? 'N/A' : v.toFixed(2));
  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    class: 'composer-svg',
    'aria-label': `Next 7 days. ${baselineName}: peak ACWR ${ratio(baseline.peakACWR)}, ${baseline.daysOver} days over the daily ceiling. `
      + `Adjusted plan: peak ACWR ${ratio(adjusted.peakACWR)}, ${adjusted.daysOver} days over the daily ceiling.`,
  });

  /* ----- Lane 1: ACWR ----- */
  const ratios = [startACWR, ...baseline.days.map((d) => d.acwr), ...adjusted.days.map((d) => d.acwr)]
    .filter((v) => v !== null);
  const rMax = Math.max(1.7, ...ratios) * 1.08;
  // A ratio line needs no zero baseline: spend the lane on the range in play.
  const rMin = Math.min(0.7, ...ratios) * 0.9;
  const yR = (v) => TOP + ACWR_LANE * (1 - (v - rMin) / (rMax - rMin));

  el('rect', {
    x: COMPOSER_GUTTER, y: yR(1.3), width: right - COMPOSER_GUTTER, height: yR(0.8) - yR(1.3),
    class: 'composer-safe', 'data-role': 'safe-zone-band',
  }, svg);
  for (const [v, cls] of [[0.8, 'composer-rule-safe'], [1.3, 'composer-rule-safe'], [1.5, 'composer-rule-danger']]) {
    el('line', { x1: COMPOSER_GUTTER, y1: yR(v), x2: right, y2: yR(v), class: cls }, svg);
    el('text', { x: COMPOSER_GUTTER - 6, y: yR(v) + 4, 'text-anchor': 'end', class: 'composer-axis' }, svg, v.toFixed(1));
  }
  el('text', { x: 0, y: 11, class: 'composer-lane' }, svg, 'ACWR');

  const line = (evaluation, role) => {
    const points = [[0, startACWR], ...evaluation.days.map((d) => [d.day, d.acwr])].filter(([, v]) => v !== null);
    if (points.length < 2) return;
    el('polyline', {
      points: points.map(([i, v]) => `${x(i).toFixed(1)},${yR(v).toFixed(1)}`).join(' '),
      class: role, 'data-role': role,
    }, svg);
  };
  line(baseline, 'composer-line-baseline');
  line(adjusted, 'composer-line-adjusted');

  if (startACWR !== null) {
    el('circle', { cx: x(0), cy: yR(startACWR), r: 4, class: `composer-dot ${acwrZone(startACWR)}` }, svg);
    el('text', { x: x(0), y: yR(startACWR) - 9, 'text-anchor': 'middle', class: 'composer-value' }, svg, `${compact ? '' : 'Today '}${startACWR.toFixed(2)}`);
  }
  for (const d of adjusted.days) {
    if (d.acwr === null) continue;
    const other = baseline.days[d.day - 1].acwr;
    // Label on the side away from the baseline line, and never into the top edge.
    const below = other !== null && other > d.acwr + 0.005;
    el('circle', {
      cx: x(d.day), cy: yR(d.acwr), r: 5, class: `composer-dot ${acwrZone(d.acwr)}`,
      'data-role': 'composer-dot', 'data-day': d.day, 'data-acwr': d.acwr.toFixed(4),
    }, svg);
    el('text', {
      x: x(d.day), y: yR(d.acwr) + (below ? 18 : -10), 'text-anchor': 'middle', class: 'composer-value',
    }, svg, d.acwr.toFixed(2));
  }

  /* ----- Lane 2: load against the live ceiling ----- */
  const floor = TOP + ACWR_LANE + GAP + LOAD_LANE;
  const lMax = Math.max(1, ...[...baseline.days, ...adjusted.days].flatMap((d) => [d.load, d.ceiling])) * 1.16;
  const yL = (v) => floor - (v / lMax) * LOAD_LANE;
  el('text', { x: 0, y: floor - LOAD_LANE + 4, class: 'composer-lane' }, svg, 'Load');
  el('text', { x: COMPOSER_GUTTER - 6, y: floor, 'text-anchor': 'end', class: 'composer-axis' }, svg, '0');
  el('line', { x1: COMPOSER_GUTTER, y1: floor, x2: right, y2: floor, class: 'composer-floor' }, svg);

  const bar = Math.min(26, col * 0.32);
  for (const d of adjusted.days) {
    const cx = x(d.day);
    const before = baseline.days[d.day - 1].load;
    el('rect', {
      x: cx - bar - 1, y: yL(before), width: bar, height: floor - yL(before),
      class: 'composer-bar-baseline', 'data-role': 'baseline-bar',
    }, svg);
    el('rect', {
      x: cx + 1, y: yL(d.load), width: bar, height: floor - yL(d.load),
      class: `composer-bar ${d.over ? 'over' : 'within'}`,
      'data-role': 'adjusted-bar', 'data-day': d.day, 'data-over': d.over,
    }, svg);
    el('line', {
      x1: cx - col / 2 + 2, y1: yL(d.ceiling), x2: cx + col / 2 - 2, y2: yL(d.ceiling),
      class: 'composer-ceiling', 'data-role': 'ceiling-line', 'data-ceiling': d.ceiling,
    }, svg);
    if (d.over) {
      el('text', {
        x: cx + 1 + bar / 2, y: yL(d.load) - 4, 'text-anchor': 'middle', class: 'composer-over',
      }, svg, 'over');
    }
  }

  if (compact) {
    ['Today', ...labels].forEach((label, i) => {
      el('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', class: 'composer-axis' }, svg, label);
    });
  }

  container.replaceChildren(svg);
}
