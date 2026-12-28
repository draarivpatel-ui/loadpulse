/**
 * Safe-DOM SVG Chart Renderer for the 28-Day Return-to-Play Planner
 *
 * Renders all three RTP protocol EWMA ACWR curves on a y-domain that defaults
 * to 0.5 to 2.2 and expands to include all plotted data, with horizontal 1.3
 * caution and 1.5 high-risk reference lines.
 *
 * All elements are constructed via document.createElementNS and textContent.
 * Zero innerHTML with dynamic data. Zero external dependencies.
 *
 * Curve colors use the app's zone tokens, which meet WCAG AA in both
 * themes (verified in tests/rtp.test.js and tests/accessibility.test.js):
 *   conservative -> --low (slate blue), standard -> --sweet (green),
 *   aggressive -> --accent (ink), 1.3 line -> --caution, 1.5 line -> --danger.
 */

import { RTP_DAYS } from '../rtp.js';

const NS = 'http://www.w3.org/2000/svg';

/** Default y-domain for the RTP ACWR trajectory chart. v25 (P2-3): the
 *  rendered domain expands beyond these defaults when data falls outside
 *  them, so low fixtures (e.g. 0.1617) are never silently clipped. */
const Y_MIN = 0.5;
const Y_MAX = 2.2;

/** Reference lines drawn across the chart. */
const CAUTION_LINE = 1.3;
const HIGH_RISK_LINE = 1.5;

/** Curve color token per protocol id. */
const PROTOCOL_COLOR_VAR = {
  conservative: '--low',
  standard: '--sweet',
  aggressive: '--accent',
};

/** Create an SVG element with attributes and optional text content. */
function el(tag, attrs = {}, parent, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

/** Get a CSS custom property value. */
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Clamp a value into the active y-domain for drawing. */
function clampY(v, yMin, yMax) {
  return Math.min(yMax, Math.max(yMin, v));
}

/**
 * Render the 28-day RTP ACWR trajectory chart with all three protocol curves.
 *
 * @param {HTMLElement} container - target element (cleared via replaceChildren)
 * @param {object} opts
 * @param {object} opts.projections - map of protocolId -> projection from computeAllProtocols()
 * @param {string[]} opts.protocolIds - protocol ids to draw, in legend order
 * @param {number} opts.layoffDays - simulated layoff duration (7, 14, or 21)
 * @param {string|null} [opts.focusProtocolId] - protocol id to emphasize; others dim
 * @param {number} [opts.height=340]
 */
export function renderRTPChart(container, opts) {
  const { projections, protocolIds, layoffDays, focusProtocolId = null, height = 340 } = opts;
  // Safe clear: replaceChildren removes all children without innerHTML
  container.replaceChildren();
  if (!projections || !Array.isArray(protocolIds) || protocolIds.length === 0) return;

  // v25 (P2-3): expand the y-domain to include all plotted data (rounded out
  // to 0.1) so nothing is silently clipped to the default 0.5-2.2 range.
  let dataMin = Infinity;
  let dataMax = -Infinity;
  for (const id of protocolIds) {
    const p = projections[id];
    if (!p || !Array.isArray(p.days)) continue;
    for (const d of p.days) {
      const v = d.acwr;
      if (v === null || Number.isNaN(v)) continue;
      if (v < dataMin) dataMin = v;
      if (v > dataMax) dataMax = v;
    }
  }
  const yMin = Number.isFinite(dataMin) ? Math.min(Y_MIN, Math.floor(dataMin * 10) / 10) : Y_MIN;
  const yMax = Number.isFinite(dataMax) ? Math.max(Y_MAX, Math.ceil(dataMax * 10) / 10) : Y_MAX;

  const days = RTP_DAYS;
  const W = 800;
  const H = height;
  const margin = { top: 24, right: 96, bottom: 48, left: 56 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Return-to-play EWMA ACWR trajectories for a ${layoffDays}-day layoff followed by a 28-day ramp, comparing ${protocolIds.length} protocols`,
    'data-layoff': String(layoffDays),
    'data-role': 'rtp-chart',
    'data-y-min': String(yMin),
    'data-y-max': String(yMax),
  });

  const x = (dayIdx) => margin.left + (dayIdx / (days - 1)) * iw;
  const y = (v) => margin.top + ih - ((clampY(v, yMin, yMax) - yMin) / (yMax - yMin)) * ih;

  // Grid lines + y-axis labels across the active domain
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + (i / yTicks) * (yMax - yMin);
    const yy = y(val);
    el('line', {
      x1: margin.left, y1: yy, x2: W - margin.right, y2: yy,
      stroke: cssVar('--chart-grid'), 'stroke-width': 1,
      'data-role': 'grid', 'aria-hidden': 'true',
    }, svg);
    el('text', {
      x: margin.left - 6, y: yy + 3, 'text-anchor': 'end',
      'font-size': 10, fill: cssVar('--text-muted'),
    }, svg, val.toFixed(1));
  }

  // Caution (1.3) and high-risk (1.5) horizontal reference lines
  for (const [value, colorVar, label] of [
    [CAUTION_LINE, '--caution', '1.3 caution'],
    [HIGH_RISK_LINE, '--danger', '1.5 high risk'],
  ]) {
    el('line', {
      x1: margin.left, y1: y(value), x2: W - margin.right, y2: y(value),
      stroke: cssVar(colorVar), 'stroke-width': 1.5, 'stroke-dasharray': '6 4',
      'data-role': value === CAUTION_LINE ? 'caution-line' : 'high-risk-line',
    }, svg);
    el('text', {
      x: W - margin.right + 6, y: y(value) + 3,
      'font-size': 10, fill: cssVar(colorVar), 'font-weight': 700,
    }, svg, label);
  }

  // X-axis day labels (weekly)
  for (const dayIdx of [0, 6, 13, 20, 27]) {
    el('text', {
      x: x(dayIdx), y: H - margin.bottom + 16, 'text-anchor': 'middle',
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg, `D${dayIdx + 1}`);
  }

  // Axis lines
  el('line', {
    x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'data-role': 'axis',
  }, svg);
  el('line', {
    x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'data-role': 'axis',
  }, svg);

  // Protocol curves (all three on one chart)
  for (const id of protocolIds) {
    const p = projections[id];
    if (!p || !Array.isArray(p.days)) continue;
    const pts = [];
    for (let i = 0; i < p.days.length; i++) {
      const v = p.days[i].acwr;
      if (v === null || Number.isNaN(v)) continue;
      pts.push(`${x(i)},${y(v)}`);
    }
    if (pts.length < 2) continue;
    const dimmed = focusProtocolId !== null && focusProtocolId !== id;
    el('polyline', {
      points: pts.join(' '),
      fill: 'none',
      stroke: cssVar(PROTOCOL_COLOR_VAR[id] || '--accent'),
      'stroke-width': dimmed ? 1.5 : 2.5,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      opacity: dimmed ? 0.25 : 1,
      'data-role': 'rtp-curve',
      'data-protocol': id,
    }, svg);
  }

  // Legend
  const legendY = H - 8;
  let lx = margin.left;
  for (const id of protocolIds) {
    const p = projections[id];
    const label = p && p.protocol ? p.protocol.shortLabel : id;
    el('line', {
      x1: lx, y1: legendY - 3, x2: lx + 16, y2: legendY - 3,
      stroke: cssVar(PROTOCOL_COLOR_VAR[id] || '--accent'), 'stroke-width': 2.5,
      'data-role': 'legend-swatch',
    }, svg);
    const textEl = el('text', {
      x: lx + 20, y: legendY,
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg, label);
    lx += 20 + label.length * 5.5 + 14;
  }

  container.appendChild(svg);

  // v25 (P2-3): horizontal scroll cue when the chart overflows its container
  // (phone viewports), so Day 28 and the threshold labels are discoverable.
  const parent = container.parentElement;
  if (parent) {
    let cue = null;
    for (const child of parent.children) {
      if (child.classList && child.classList.contains('chart-scroll-cue')) { cue = child; break; }
    }
    const overflows = container.scrollWidth > container.clientWidth + 1;
    if (overflows && !cue) {
      cue = document.createElement('p');
      cue.className = 'chart-scroll-cue table-note';
      container.insertAdjacentElement('beforebegin', cue);
    }
    if (cue) {
      cue.textContent = overflows
        ? 'Scroll the chart sideways to see all 28 days and the 1.3 / 1.5 threshold labels.'
        : '';
      if (!overflows) cue.remove();
    }
  }
}
