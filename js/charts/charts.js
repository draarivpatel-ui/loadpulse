/**
 * Interactive SVG Chart Library
 * Zero external dependencies. All charts are hand-rolled SVG.
 * Responsive via viewBox. Tooltips via mouse events.
 */

import { ZONE_LABELS, formatPct } from '../engine/triage.js';
import { escapeHtml } from '../engine/csv.js';

const NS = 'http://www.w3.org/2000/svg';

/** Create an SVG element with attributes. */
function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (parent) parent.appendChild(node);
  return node;
}

/** Get a CSS custom property value. */
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Format a number for display. */
function fmt(v, decimals = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return 'N/A';
  return v.toFixed(decimals);
}

/**
 * Wrap a long axis label onto up to two lines (split before the first
 * parenthetical) so it fits inside the left margin instead of clipping off
 * the SVG edge on narrow screens. Returns an array of 1 or 2 lines.
 */
function wrapAxisLabel(label) {
  const idx = String(label).indexOf(' (');
  if (idx <= 0) return [String(label)];
  return [String(label).slice(0, idx), String(label).slice(idx + 1)];
}

/** Shared tooltip element. */
let tooltipEl = null;
function getTooltip() {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'chart-tooltip';
    document.body.appendChild(tooltipEl);
  }
  return tooltipEl;
}

function showTooltip(evt, html) {
  const tip = getTooltip();
  tip.innerHTML = html;
  tip.style.display = 'block';
  tip.style.left = (evt.clientX + 14) + 'px';
  tip.style.top = (evt.clientY + 14) + 'px';
}

function hideTooltip() {
  const tip = getTooltip();
  tip.style.display = 'none';
}

/**
 * Render the ACWR danger-zone band chart.
 * Shows ACWR line with colored background bands for risk zones.
 * When `zeroCentered` is true, renders a difference chart with a
 * zero-centered Y axis (no danger bands, clear y=0 reference line).
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {number[]} opts.dates - x-axis labels (date strings)
 * @param {object[]} opts.series - [{name, values, color, dash}]
 * @param {number} [opts.height=320]
 * @param {boolean} [opts.zeroCentered=false] - render as zero-centered difference chart
 */
export function renderACWRChart(container, opts) {
  const { dates, series, height = 320, zeroCentered = false } = opts;
  container.innerHTML = '';
  if (!dates.length || !series.length) return;

  const W = 800;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': zeroCentered ? 'Coupling bias difference chart' : 'ACWR chart with danger zone bands',
  });

  // Collect all values for y-domain
  const allVals = series.flatMap((s) => s.values).filter((v) => v !== null && !Number.isNaN(v));

  let yMax, yMin;
  if (zeroCentered) {
    const absMax = Math.max(0.1, ...allVals.map((v) => Math.abs(v))) * 1.15;
    yMax = absMax;
    yMin = -absMax;
  } else {
    yMax = Math.max(2.0, ...allVals) * 1.1;
    yMin = 0;
  }

  const x = (i) => margin.left + (i / Math.max(1, dates.length - 1)) * iw;
  const y = (v) => margin.top + ih - ((v - yMin) / (yMax - yMin)) * ih;

  if (zeroCentered) {
    // Zero reference line (prominent)
    el('line', {
      x1: margin.left, y1: y(0), x2: W - margin.right, y2: y(0),
      stroke: cssVar('--chart-axis'), 'stroke-width': 1.5, 'data-role': 'zero-line',
    }, svg);
    el('text', {
      x: W - margin.right + 4, y: y(0) + 3,
      'font-size': 9, fill: cssVar('--text-muted'), 'font-weight': 700,
    }, svg).textContent = '0';
  } else {
    // Danger zone bands
    const bands = [
      { from: 0, to: 0.8, color: cssVar('--low-subtle'), label: 'Under-trained' },
      { from: 0.8, to: 1.3, color: cssVar('--sweet-subtle'), label: 'Sweet spot' },
      { from: 1.3, to: 1.5, color: cssVar('--caution-subtle'), label: 'Caution' },
      { from: 1.5, to: yMax, color: cssVar('--danger-subtle'), label: 'Danger' },
    ];

    for (const band of bands) {
      const y1 = y(Math.min(band.to, yMax));
      const y2 = y(Math.max(band.from, yMin));
      el('rect', {
        x: margin.left, y: y1, width: iw, height: Math.max(0, y2 - y1),
        fill: band.color, opacity: 0.5,
      }, svg);
    }

    // Zone boundary lines
    for (const z of [0.8, 1.3, 1.5]) {
      if (z > yMax) continue;
      el('line', {
        x1: margin.left, y1: y(z), x2: W - margin.right, y2: y(z),
        stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.5,
      }, svg);
      el('text', {
        x: W - margin.right + 4, y: y(z) + 3,
        'font-size': 9, fill: cssVar('--text-muted'),
      }, svg).textContent = z.toFixed(1);
    }
  }

  // Grid lines + y-axis labels
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + (i / yTicks) * (yMax - yMin);
    const yy = y(val);
    el('line', {
      x1: margin.left, y1: yy, x2: W - margin.right, y2: yy,
      stroke: cssVar('--chart-grid'), 'stroke-width': 1,
    }, svg);
    el('text', {
      x: margin.left - 6, y: yy + 3, 'text-anchor': 'end',
      'font-size': 10, fill: cssVar('--text-muted'),
    }, svg).textContent = zeroCentered ? val.toFixed(2) : val.toFixed(1);
  }

  // X-axis labels (show ~6 dates)
  const xLabelEvery = Math.max(1, Math.floor(dates.length / 6));
  for (let i = 0; i < dates.length; i += xLabelEvery) {
    el('text', {
      x: x(i), y: H - margin.bottom + 16, 'text-anchor': 'middle',
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg).textContent = dates[i].slice(5); // MM-DD
  }

  // Axis lines
  el('line', {
    x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1,
  }, svg);
  el('line', {
    x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1,
  }, svg);

  // Series lines
  for (const s of series) {
    const pts = [];
    for (let i = 0; i < s.values.length; i++) {
      const v = s.values[i];
      if (v === null || Number.isNaN(v)) continue;
      pts.push(`${x(i)},${y(v)}`);
    }
    if (pts.length < 2) continue;
    el('polyline', {
      points: pts.join(' '),
      fill: 'none',
      stroke: s.color,
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      'stroke-dasharray': s.dash || 'none',
    }, svg);
  }

  // Interactive hover layer
  const hoverLine = el('line', {
    y1: margin.top, y2: H - margin.bottom,
    stroke: cssVar('--accent'), 'stroke-width': 1, opacity: 0,
    'pointer-events': 'none',
  }, svg);

  const hoverDots = series.map((s) =>
    el('circle', { r: 4, fill: s.color, opacity: 0, 'pointer-events': 'none' }, svg)
  );

  const overlay = el('rect', {
    x: margin.left, y: margin.top, width: iw, height: ih,
    fill: 'transparent', style: 'cursor: crosshair',
  }, svg);

  overlay.addEventListener('mousemove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = W / rect.width;
    const mx = (evt.clientX - rect.left) * scaleX;
    const idx = Math.round(((mx - margin.left) / iw) * (dates.length - 1));
    const i = Math.max(0, Math.min(dates.length - 1, idx));

    hoverLine.setAttribute('x1', x(i));
    hoverLine.setAttribute('x2', x(i));
    hoverLine.setAttribute('opacity', 0.4);

    let html = `<strong>${escapeHtml(dates[i])}</strong><br>`;
    series.forEach((s, si) => {
      const v = s.values[i];
      if (v !== null && !Number.isNaN(v)) {
        hoverDots[si].setAttribute('cx', x(i));
        hoverDots[si].setAttribute('cy', y(v));
        hoverDots[si].setAttribute('opacity', 1);
        html += `<span style="color:${s.color}">&#9679;</span> ${escapeHtml(s.name)}: <strong>${fmt(v)}</strong><br>`;
      } else {
        hoverDots[si].setAttribute('opacity', 0);
      }
    });
    showTooltip(evt, html);
  });

  overlay.addEventListener('mouseleave', () => {
    hoverLine.setAttribute('opacity', 0);
    hoverDots.forEach((d) => d.setAttribute('opacity', 0));
    hideTooltip();
  });

  // Legend
  const legendY = 12;
  let legendX = margin.left;
  for (const s of series) {
    el('line', {
      x1: legendX, y1: legendY, x2: legendX + 20, y2: legendY,
      stroke: s.color, 'stroke-width': 2, 'stroke-dasharray': s.dash || 'none',
    }, svg);
    const txt = el('text', {
      x: legendX + 24, y: legendY + 3, 'font-size': 10, fill: cssVar('--text-secondary'),
    }, svg);
    txt.textContent = s.name;
    legendX += 24 + s.name.length * 5.5 + 16;
  }

  container.appendChild(svg);
}

/**
 * Render the Banister Fitness-Fatigue dual curve chart.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {string[]} opts.dates
 * @param {number[]} opts.fitness
 * @param {number[]} opts.fatigue
 * @param {number[]} opts.readiness
 * @param {number} [opts.height=320]
 */
export function renderFitnessFatigueChart(container, opts) {
  const { dates, fitness, fatigue, readiness, height = 320 } = opts;
  container.innerHTML = '';
  if (!dates.length) return;

  const W = 800;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Fitness-Fatigue-Readiness chart',
  });

  const allVals = [...fitness, ...fatigue, ...readiness];
  const yMax = Math.max(...allVals) * 1.1;
  const yMin = Math.min(...allVals, 0);

  const x = (i) => margin.left + (i / Math.max(1, dates.length - 1)) * iw;
  const y = (v) => margin.top + ih - ((v - yMin) / (yMax - yMin)) * ih;

  // Zero line
  if (yMin < 0 && yMax > 0) {
    el('line', {
      x1: margin.left, y1: y(0), x2: W - margin.right, y2: y(0),
      stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.6,
    }, svg);
  }

  // Grid + y-axis
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + (i / yTicks) * (yMax - yMin);
    const yy = y(val);
    el('line', {
      x1: margin.left, y1: yy, x2: W - margin.right, y2: yy,
      stroke: cssVar('--chart-grid'), 'stroke-width': 1,
    }, svg);
    el('text', {
      x: margin.left - 6, y: yy + 3, 'text-anchor': 'end',
      'font-size': 10, fill: cssVar('--text-muted'),
    }, svg).textContent = val.toFixed(0);
  }

  // X-axis labels
  const xLabelEvery = Math.max(1, Math.floor(dates.length / 6));
  for (let i = 0; i < dates.length; i += xLabelEvery) {
    el('text', {
      x: x(i), y: H - margin.bottom + 16, 'text-anchor': 'middle',
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg).textContent = dates[i].slice(5);
  }

  // Axis lines
  el('line', {
    x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1,
  }, svg);
  el('line', {
    x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom,
    stroke: cssVar('--chart-axis'), 'stroke-width': 1,
  }, svg);

  // Draw series
  const seriesDefs = [
    { name: 'Fitness', values: fitness, color: cssVar('--accent'), width: 2.5 },
    { name: 'Fatigue', values: fatigue, color: cssVar('--danger'), width: 2 },
    { name: 'Readiness', values: readiness, color: cssVar('--caution'), width: 2, dash: '6 3' },
  ];

  for (const s of seriesDefs) {
    const pts = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    el('polyline', {
      points: pts, fill: 'none', stroke: s.color,
      'stroke-width': s.width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      'stroke-dasharray': s.dash || 'none',
    }, svg);
  }

  // Hover
  const hoverLine = el('line', {
    y1: margin.top, y2: H - margin.bottom,
    stroke: cssVar('--accent'), 'stroke-width': 1, opacity: 0, 'pointer-events': 'none',
  }, svg);

  const hoverDots = seriesDefs.map((s) =>
    el('circle', { r: 4, fill: s.color, opacity: 0, 'pointer-events': 'none' }, svg)
  );

  const overlay = el('rect', {
    x: margin.left, y: margin.top, width: iw, height: ih,
    fill: 'transparent', style: 'cursor: crosshair',
  }, svg);

  overlay.addEventListener('mousemove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = W / rect.width;
    const mx = (evt.clientX - rect.left) * scaleX;
    const idx = Math.round(((mx - margin.left) / iw) * (dates.length - 1));
    const i = Math.max(0, Math.min(dates.length - 1, idx));

    hoverLine.setAttribute('x1', x(i));
    hoverLine.setAttribute('x2', x(i));
    hoverLine.setAttribute('opacity', 0.4);

    let html = `<strong>${escapeHtml(dates[i])}</strong><br>`;
    seriesDefs.forEach((s, si) => {
      hoverDots[si].setAttribute('cx', x(i));
      hoverDots[si].setAttribute('cy', y(s.values[i]));
      hoverDots[si].setAttribute('opacity', 1);
      html += `<span style="color:${s.color}">&#9679;</span> ${escapeHtml(s.name)}: <strong>${fmt(s.values[i], 1)}</strong><br>`;
    });
    showTooltip(evt, html);
  });

  overlay.addEventListener('mouseleave', () => {
    hoverLine.setAttribute('opacity', 0);
    hoverDots.forEach((d) => d.setAttribute('opacity', 0));
    hideTooltip();
  });

  // Legend
  let legendX = margin.left;
  for (const s of seriesDefs) {
    el('line', {
      x1: legendX, y1: 12, x2: legendX + 20, y2: 12,
      stroke: s.color, 'stroke-width': 2, 'stroke-dasharray': s.dash || 'none',
    }, svg);
    el('text', {
      x: legendX + 24, y: 15, 'font-size': 10, fill: cssVar('--text-secondary'),
    }, svg).textContent = s.name;
    legendX += 24 + s.name.length * 5.5 + 16;
  }

  container.appendChild(svg);
}

/**
 * Render an ROC curve.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {number[]} opts.fpr
 * @param {number[]} opts.tpr
 * @param {number} opts.auc
 * @param {number} [opts.height=300]
 */
export function renderROCChart(container, opts) {
  const { fpr, tpr, auc, height = 300 } = opts;
  container.innerHTML = '';

  // v24: AUC is null for a single-class split (0 events or 0 non-events);
  // render an explicit undefined note instead of crashing on null.toFixed.
  const aucFinite = typeof auc === 'number' && Number.isFinite(auc);
  const aucLabel = aucFinite ? `AUC = ${auc.toFixed(3)}` : 'AUC undefined (single-class split)';

  const W = 400;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': aucFinite ? `ROC curve, AUC ${auc.toFixed(3)}` : 'ROC curve, AUC undefined (single-class split)',
  });

  const x = (v) => margin.left + v * iw;
  const y = (v) => margin.top + ih - v * ih;

  // Diagonal reference
  el('line', {
    x1: x(0), y1: y(0), x2: x(1), y2: y(1),
    stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4',
  }, svg);

  // Grid
  for (let i = 0; i <= 4; i++) {
    const v = i / 4;
    el('line', { x1: x(v), y1: y(0), x2: x(v), y2: y(1), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('line', { x1: x(0), y1: y(v), x2: x(1), y2: y(v), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: x(v), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(2);
    el('text', { x: margin.left - 6, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(2);
  }

  // Axis labels
  el('text', { x: margin.left + iw / 2, y: H - 4, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = 'False Positive Rate';
  const yLabel = el('text', { x: 12, y: margin.top + ih / 2, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600, transform: `rotate(-90 12 ${margin.top + ih / 2})` }, svg);
  yLabel.textContent = 'True Positive Rate';

  // ROC curve
  const pts = fpr.map((f, i) => `${x(f)},${y(tpr[i])}`).join(' ');
  el('polyline', {
    points: pts, fill: 'none', stroke: cssVar('--accent'),
    'stroke-width': 2.5, 'stroke-linejoin': 'round',
  }, svg);

  // AUC annotation
  el('text', {
    x: W - margin.right - 8, y: H - margin.bottom - 12, 'text-anchor': 'end',
    'font-size': 13, 'font-weight': 700, fill: cssVar('--accent'),
  }, svg).textContent = aucLabel;

  // Axis lines
  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  container.appendChild(svg);
}

/**
 * Render a calibration plot (reliability diagram).
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object[]} opts.bins - [{meanPredicted, observedFreq, count}]
 * @param {number} [opts.height=300]
 */
export function renderCalibrationChart(container, opts) {
  const { bins, height = 300 } = opts;
  container.innerHTML = '';

  const W = 400;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Calibration plot',
  });

  const x = (v) => margin.left + v * iw;
  const y = (v) => margin.top + ih - v * ih;

  // Perfect calibration diagonal
  el('line', {
    x1: x(0), y1: y(0), x2: x(1), y2: y(1),
    stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4',
  }, svg);

  // Grid
  for (let i = 0; i <= 4; i++) {
    const v = i / 4;
    el('line', { x1: x(v), y1: y(0), x2: x(v), y2: y(1), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('line', { x1: x(0), y1: y(v), x2: x(1), y2: y(v), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: x(v), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(2);
    el('text', { x: margin.left - 6, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(2);
  }

  el('text', { x: margin.left + iw / 2, y: H - 4, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = 'Mean Predicted Probability';
  const yLabel = el('text', { x: 12, y: margin.top + ih / 2, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600, transform: `rotate(-90 12 ${margin.top + ih / 2})` }, svg);
  yLabel.textContent = 'Observed Frequency';

  // Calibration points
  for (const b of bins) {
    const cx = x(b.meanPredicted);
    const cy = y(b.observedFreq);
    const r = Math.max(4, Math.min(12, Math.sqrt(b.count) * 1.5));
    const circle = el('circle', {
      cx, cy, r,
      fill: cssVar('--accent'), opacity: 0.6,
      stroke: cssVar('--accent'), 'stroke-width': 1.5,
    }, svg);
    circle.addEventListener('mousemove', (evt) => {
      showTooltip(evt, `Bin ${b.bin + 1}<br>Predicted: <strong>${fmt(b.meanPredicted, 3)}</strong><br>Observed: <strong>${fmt(b.observedFreq, 3)}</strong><br>Count: ${b.count}`);
    });
    circle.addEventListener('mouseleave', hideTooltip);
  }

  // Connect points
  if (bins.length > 1) {
    const sorted = [...bins].sort((a, b) => a.meanPredicted - b.meanPredicted);
    const pts = sorted.map((b) => `${x(b.meanPredicted)},${y(b.observedFreq)}`).join(' ');
    el('polyline', {
      points: pts, fill: 'none', stroke: cssVar('--accent'),
      'stroke-width': 1.5, opacity: 0.5,
    }, svg);
  }

  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  container.appendChild(svg);
}

/**
 * Render a publication-grade reliability diagram (calibration curve)
 * comparing two models side by side against the perfect-calibration diagonal.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {{bins: object[], label: string, color: string}} opts.seriesA - first model curve
 * @param {{bins: object[], label: string, color: string}} opts.seriesB - second model curve
 * @param {number} [opts.height=340]
 */
export function renderReliabilityDiagram(container, opts) {
  const { seriesA, seriesB, height = 340 } = opts;
  container.innerHTML = '';

  const W = 480;
  const H = height;
  const margin = { top: 30, right: 20, bottom: 50, left: 55 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Reliability diagram comparing model calibration',
  });

  const x = (v) => margin.left + v * iw;
  const y = (v) => margin.top + ih - v * ih;

  // Perfect calibration diagonal (y = x)
  el('line', {
    x1: x(0), y1: y(0), x2: x(1), y2: y(1),
    stroke: cssVar('--chart-axis'), 'stroke-width': 1.5, 'stroke-dasharray': '5 4',
  }, svg);
  el('text', {
    x: x(0.82), y: y(0.88), 'font-size': 9, fill: cssVar('--text-muted'),
    'font-style': 'italic',
  }, svg).textContent = 'Perfect calibration';

  // Grid
  for (let i = 0; i <= 5; i++) {
    const v = i / 5;
    el('line', { x1: x(v), y1: y(0), x2: x(v), y2: y(1), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('line', { x1: x(0), y1: y(v), x2: x(1), y2: y(v), stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: x(v), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(1);
    el('text', { x: margin.left - 6, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(1);
  }

  // Axis labels
  el('text', { x: margin.left + iw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = 'Mean Predicted Risk';
  const yLabel = el('text', { x: 14, y: margin.top + ih / 2, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600, transform: `rotate(-90 14 ${margin.top + ih / 2})` }, svg);
  yLabel.textContent = 'Simulated Complaint Rate';

  // Draw each series
  // P1-8 (v29): collision-free count-label placement. Both models can place
  // bins in the same small region (e.g. two near-zero points around x=0.2),
  // so a naive cy - r - 3 offset overlaps labels. Track placed label boxes
  // and nudge colliding labels upward until they clear.
  const placedLabels = [];
  const LABEL_W = 30;
  const LABEL_H = 10;
  const tryPlaceLabel = (cx, cy, r) => {
    let ly = cy - r - 3;
    for (let attempt = 0; attempt < 12; attempt++) {
      const box = { x1: cx - LABEL_W / 2, x2: cx + LABEL_W / 2, y1: ly - LABEL_H, y2: ly + 2 };
      const hit = placedLabels.some((p) => !(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2));
      if (!hit) {
        placedLabels.push(box);
        return ly;
      }
      ly -= LABEL_H + 2;
    }
    const box = { x1: cx - LABEL_W / 2, x2: cx + LABEL_W / 2, y1: ly - LABEL_H, y2: ly + 2 };
    placedLabels.push(box);
    return ly;
  };

  for (const series of [seriesA, seriesB]) {
    if (!series || !series.bins || series.bins.length === 0) continue;
    const sorted = [...series.bins].sort((a, b) => a.meanPredicted - b.meanPredicted);

    // Connect points with a line
    if (sorted.length > 1) {
      const pts = sorted.map((b) => `${x(b.meanPredicted)},${y(b.observedFreq)}`).join(' ');
      el('polyline', {
        points: pts, fill: 'none', stroke: series.color,
        'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        opacity: 0.7,
      }, svg);
    }

    // Draw points sized by bin count
    for (const b of sorted) {
      const cx = x(b.meanPredicted);
      const cy = y(b.observedFreq);
      const r = Math.max(4, Math.min(14, Math.sqrt(b.count) * 1.8));
      const circle = el('circle', {
        cx, cy, r,
        fill: series.color, opacity: 0.8, 'data-role': 'reliability-dot',
        stroke: series.color, 'stroke-width': 2,
        tabindex: 0,
        role: 'img',
        'aria-label': `${series.label} bin ${b.binLower.toFixed(1)} to ${b.binUpper.toFixed(1)}: predicted ${fmt(b.meanPredicted, 3)}, observed ${fmt(b.observedFreq, 3)}, n = ${b.count}`,
      }, svg);
      const tipHtml = `<strong>${series.label}</strong><br>Bin ${(b.binLower).toFixed(1)}-${(b.binUpper).toFixed(1)}<br>Predicted: <strong>${fmt(b.meanPredicted, 3)}</strong><br>Observed: <strong>${fmt(b.observedFreq, 3)}</strong><br>n = ${b.count}`;
      circle.addEventListener('mousemove', (evt) => showTooltip(evt, tipHtml));
      circle.addEventListener('mouseleave', hideTooltip);
      circle.addEventListener('focus', (evt) => {
        const rect = circle.getBoundingClientRect();
        showTooltip({ clientX: rect.left + rect.width / 2, clientY: rect.top }, tipHtml);
      });
      circle.addEventListener('blur', hideTooltip);

      // Bin count label with collision-free placement (P1-8)
      const labelY = tryPlaceLabel(cx, cy, r);
      el('text', {
        x: cx, y: labelY, 'text-anchor': 'middle',
        'font-size': 8, fill: cssVar('--text-muted'), 'font-weight': 600,
        'data-role': 'reliability-count-label',
      }, svg).textContent = `n=${b.count}`;
    }
  }

  // Axis lines
  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  // Legend
  let legendX = margin.left;
  for (const series of [seriesA, seriesB]) {
    if (!series) continue;
    el('line', { x1: legendX, y1: 14, x2: legendX + 20, y2: 14, stroke: series.color, 'stroke-width': 3 }, svg);
    el('circle', { cx: legendX + 10, cy: 14, r: 4, fill: series.color, opacity: 0.8, stroke: series.color, 'stroke-width': 1.5 }, svg);
    el('text', { x: legendX + 26, y: 17, 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = series.label;
    legendX += 26 + series.label.length * 5.5 + 20;
  }

  container.appendChild(svg);
}

/**
 * Render an overlaid dual-athlete trajectory chart for head-to-head comparison.
 * Shows ACWR and calibrated risk for two athletes on the same axes.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {string[]} opts.dates - x-axis date labels
 * @param {{name: string, acwr: (number|null)[], risk: (number|null)[], color: string}} opts.athleteA
 * @param {{name: string, acwr: (number|null)[], risk: (number|null)[], color: string}} opts.athleteB
 * @param {number} [opts.height=320]
 */
export function renderHeadToHeadChart(container, opts) {
  const { dates = [], athleteA, athleteB, height = 320 } = opts;
  container.innerHTML = '';
  const totalLen = Math.max(
    dates.length,
    athleteA.acwr?.length || 0,
    athleteB.acwr?.length || 0,
    athleteA.risk?.length || 0,
    athleteB.risk?.length || 0
  );
  if (totalLen === 0) return;

  const W = 800;
  const H = height;
  const margin = { top: 30, right: 50, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Head-to-head athlete comparison chart',
  });

  // Y domain: ACWR on left (0 to max), risk on right (0 to 1)
  const allAcwr = [...(athleteA.acwr || []), ...(athleteB.acwr || [])].filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const yMaxAcwr = Math.max(2.0, ...allAcwr) * 1.1;

  const x = (i) => margin.left + (i / Math.max(1, totalLen - 1)) * iw;
  const yAcwr = (v) => margin.top + ih - (v / yMaxAcwr) * ih;
  const yRisk = (v) => margin.top + ih - v * ih;

  // Danger zone bands for ACWR
  const bands = [
    { from: 0, to: 0.8, color: cssVar('--low-subtle') },
    { from: 0.8, to: 1.3, color: cssVar('--sweet-subtle') },
    { from: 1.3, to: 1.5, color: cssVar('--caution-subtle') },
    { from: 1.5, to: yMaxAcwr, color: cssVar('--danger-subtle') },
  ];
  for (const band of bands) {
    const y1 = yAcwr(Math.min(band.to, yMaxAcwr));
    const y2 = yAcwr(Math.max(band.from, 0));
    el('rect', { x: margin.left, y: y1, width: iw, height: Math.max(0, y2 - y1), fill: band.color, opacity: 0.4 }, svg);
  }

  // Zone lines
  for (const z of [0.8, 1.3, 1.5]) {
    if (z > yMaxAcwr) continue;
    el('line', { x1: margin.left, y1: yAcwr(z), x2: W - margin.right, y2: yAcwr(z), stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.5 }, svg);
    el('text', { x: margin.left - 6, y: yAcwr(z) + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = z.toFixed(1);
  }

  // Grid + left y-axis (ACWR)
  for (let i = 0; i <= 4; i++) {
    const v = (i / 4) * yMaxAcwr;
    const yy = yAcwr(v);
    el('line', { x1: margin.left, y1: yy, x2: W - margin.right, y2: yy, stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: margin.left - 6, y: yy + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(1);
  }

  // Right y-axis (Risk %)
  for (let i = 0; i <= 4; i++) {
    const v = i / 4;
    const yy = yRisk(v);
    el('text', { x: W - margin.right + 6, y: yy + 3, 'text-anchor': 'start', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = (v * 100).toFixed(0) + '%';
  }

  // X-axis labels
  const xLabelEvery = Math.max(1, Math.floor(totalLen / 6));
  for (let i = 0; i < totalLen; i += xLabelEvery) {
    const label = dates[i] ? dates[i].slice(5) : `D${i + 1}`;
    el('text', { x: x(i), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = label;
  }

  // Axis lines
  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: W - margin.right, y1: margin.top, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  // Axis titles
  el('text', { x: margin.left - 40, y: margin.top - 8, 'font-size': 9, fill: cssVar('--text-secondary'), 'font-weight': 700 }, svg).textContent = 'ACWR';
  el('text', { x: W - margin.right + 6, y: margin.top - 8, 'font-size': 9, fill: cssVar('--text-secondary'), 'font-weight': 700 }, svg).textContent = 'Risk';

  // Draw ACWR lines (solid) and Risk lines (dashed) for each athlete
  for (const athlete of [athleteA, athleteB]) {
    // ACWR line (solid)
    const acwrPts = [];
    const acwrArr = athlete.acwr || [];
    for (let i = 0; i < Math.min(totalLen, acwrArr.length); i++) {
      const v = acwrArr[i];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      acwrPts.push(`${x(i)},${yAcwr(v)}`);
    }
    if (acwrPts.length > 1) {
      el('polyline', {
        points: acwrPts.join(' '), fill: 'none', stroke: athlete.color,
        'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }, svg);
    }

    // Risk line (dashed, thinner)
    const riskPts = [];
    const riskArr = athlete.risk || [];
    for (let i = 0; i < Math.min(totalLen, riskArr.length); i++) {
      const v = riskArr[i];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      riskPts.push(`${x(i)},${yRisk(v)}`);
    }
    if (riskPts.length > 1) {
      el('polyline', {
        points: riskPts.join(' '), fill: 'none', stroke: athlete.color,
        'stroke-width': 1.5, 'stroke-dasharray': '5 3', 'stroke-linejoin': 'round',
        opacity: 0.6,
      }, svg);
    }
  }

  // Legend
  let legendX = margin.left;
  for (const athlete of [athleteA, athleteB]) {
    el('line', { x1: legendX, y1: 14, x2: legendX + 20, y2: 14, stroke: athlete.color, 'stroke-width': 2.5 }, svg);
    el('text', { x: legendX + 24, y: 17, 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = `${athlete.name} ACWR`;
    legendX += 24 + athlete.name.length * 5.5 + 50;
    el('line', { x1: legendX, y1: 14, x2: legendX + 20, y2: 14, stroke: athlete.color, 'stroke-width': 1.5, 'stroke-dasharray': '5 3', opacity: 0.6 }, svg);
    el('text', { x: legendX + 24, y: 17, 'font-size': 10, fill: cssVar('--text-secondary') }, svg).textContent = 'Risk';
    legendX += 24 + 30 + 20;
  }

  // Hover
  const hoverLine = el('line', {
    y1: margin.top, y2: H - margin.bottom,
    stroke: cssVar('--accent'), 'stroke-width': 1, opacity: 0, 'pointer-events': 'none',
  }, svg);

  const overlay = el('rect', {
    x: margin.left, y: margin.top, width: iw, height: ih,
    fill: 'transparent', style: 'cursor: crosshair',
  }, svg);

  overlay.addEventListener('mousemove', (evt) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = W / rect.width;
    const mx = (evt.clientX - rect.left) * scaleX;
    const idx = Math.round(((mx - margin.left) / iw) * Math.max(0, totalLen - 1));
    const i = Math.max(0, Math.min(totalLen - 1, idx));

    hoverLine.setAttribute('x1', x(i));
    hoverLine.setAttribute('x2', x(i));
    hoverLine.setAttribute('opacity', 0.4);

    let html = `<strong>${escapeHtml(dates[i] || `Day ${i + 1}`)}</strong><br>`;
    for (const athlete of [athleteA, athleteB]) {
      const a = athlete.acwr && i < athlete.acwr.length ? athlete.acwr[i] : null;
      const r = athlete.risk && i < athlete.risk.length ? athlete.risk[i] : null;
      const acwrText = (a !== null && a !== undefined && Number.isFinite(a)) ? fmt(a) : 'N/A';
      const riskText = (r !== null && r !== undefined && Number.isFinite(r)) ? (r * 100).toFixed(1) + '%' : 'N/A';
      html += `<span style="color:${athlete.color}">&#9679;</span> <strong>${escapeHtml(athlete.name)}</strong><br>`;
      html += `&nbsp;&nbsp;ACWR: ${acwrText}<br>`;
      html += `&nbsp;&nbsp;Risk: ${riskText}<br>`;
    }
    showTooltip(evt, html);
  });

  overlay.addEventListener('mouseleave', () => {
    hoverLine.setAttribute('opacity', 0);
    hideTooltip();
  });

  container.appendChild(svg);
}

/**
 * Render the roster risk matrix as track lanes. Each athlete runs in one lane
 * and the marker sits at their current EWMA ACWR on a shared scale, with the
 * sweet-spot, caution, and danger stretches marked across every lane.
 *
 * @param {HTMLElement} container
 * @param {{name: string, sport: string, acwr: number|null, zone: string, risk7: number|null, readiness: number}[]} athletes - in triage order
 * @param {{isUpload?: boolean}} [opts] - P1-4 (v29): isUpload true when the
 *   active data is an uploaded CSV, so the risk column is never labeled
 *   "synthetic" for real user outcome labels.
 */
export function renderRiskMatrix(container, athletes, opts = {}) {
  const { isUpload = false } = opts;
  if (!athletes.length) {
    container.innerHTML = '';
    return;
  }

  const max = Math.max(2, ...athletes.map((a) => (a.acwr ?? 0) * 1.05));
  const pct = (v) => `${((v / max) * 100).toFixed(2)}%`;
  const bands = [['low', 0, 0.8], ['sweet', 0.8, 1.3], ['caution', 1.3, 1.5], ['danger', 1.5, max]]
    .map(([zone, from, to]) => `<i class="lane-band ${zone}" style="left:${pct(from)};width:${pct(to - from)}"></i>`)
    .join('');
  const ticks = [0.8, 1.3, 1.5]
    .map((v) => `<span style="left:${pct(v)}">${v.toFixed(1)}</span>`).join('');

  // P1-4 (v29): label the risk column by data source. Defined BEFORE the rows
  // map because riskCellLabel is referenced inside it.
  const riskColLabel = isUpload
    ? '7-day modeled complaint prob. (from uploaded log)'
    : '7-day modeled soreness/complaint prob. (synthetic)';
  const riskCellLabel = isUpload
    ? '7-day modeled complaint probability (from uploaded log labels)'
    : '7-day modeled soreness/complaint probability (synthetic)';
  const riskNote = isUpload
    ? 'The 7-day column is the modeled complaint probability compounded from the logistic model fit on this uploaded log\'s own outcome labels, assuming day-to-day independence; it is experimental and not used for the ceiling or the priority ranking.'
    : 'The 7-day column is the modeled soreness/complaint probability (synthetic demo labels), compounded from the logistic model fit on the synthetic demo roster assuming day-to-day independence; it is experimental and not used for the ceiling or the priority ranking.';

  const rows = athletes.map((a, i) => `
    <tr>
      <td class="lane-no">${i + 1}</td>
      <th scope="row"><strong>${escapeHtml(a.name)}</strong> <span class="lane-sport">${escapeHtml(a.sport)}</span></th>
      <td class="lane-acwr zone-${a.zone}" data-label="ACWR">${fmt(a.acwr)}</td>
      <td class="lane-track-cell" aria-hidden="true">
        <div class="lane-track">${bands}${a.acwr === null ? '' : `<b class="lane-marker ${a.zone}" style="left:${pct(a.acwr)}"></b>`}</div>
      </td>
      <td class="lane-zone"><span class="zone-badge ${a.zone}">${ZONE_LABELS[a.zone]}</span></td>
      <td class="lane-num" data-label="${riskCellLabel}">${formatPct(a.risk7)}</td>
      <td class="lane-num" data-label="Readiness">${fmt(a.readiness, 0)}</td>
    </tr>`).join('');

  container.innerHTML = `
    <table class="lanes">
      <thead>
        <tr>
          <th scope="col">Lane</th>
          <th scope="col">Athlete</th>
          <th scope="col">ACWR</th>
          <th class="lane-scale" aria-hidden="true"><div>${ticks}</div></th>
          <th scope="col">Zone</th>
          <th scope="col">${riskColLabel}</th>
          <th scope="col">Readiness</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="table-note">${riskNote}</p>`;
}

/**
 * Render a bar chart of injury risk by ACWR zone.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {{zone: string, count: number, injuries: number, rate: number}[]} opts.zones
 * @param {number} [opts.height=260]
 */
export function renderRiskZoneChart(container, opts) {
  const { zones, height = 260 } = opts;
  container.innerHTML = '';
  if (!zones.length) return;

  const W = 800;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Injury rate by ACWR zone',
  });

  const maxRate = Math.max(...zones.map((z) => z.rate), 0.1) * 1.2;
  const bandW = iw / zones.length;
  const barW = Math.min(80, bandW * 0.6);

  const y = (v) => margin.top + ih - (v / maxRate) * ih;

  // Grid
  for (let i = 0; i <= 4; i++) {
    const v = (i / 4) * maxRate;
    const yy = y(v);
    el('line', { x1: margin.left, y1: yy, x2: W - margin.right, y2: yy, stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: margin.left - 6, y: yy + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = (v * 100).toFixed(0) + '%';
  }

  const zoneColors = {
    low: cssVar('--low'),
    sweet: cssVar('--sweet'),
    caution: cssVar('--caution'),
    danger: cssVar('--danger'),
    unknown: cssVar('--text-muted'),
  };

  zones.forEach((z, i) => {
    const cx = margin.left + i * bandW + bandW / 2;
    const barH = (z.rate / maxRate) * ih;
    const rect = el('rect', {
      x: cx - barW / 2, y: y(z.rate), width: barW, height: Math.max(0, barH),
      fill: zoneColors[z.zone] || cssVar('--text-muted'),
      rx: 4, opacity: 0.85,
    }, svg);
    rect.addEventListener('mousemove', (evt) => {
      showTooltip(evt, `<strong>${z.zone}</strong><br>Injury rate: <strong>${(z.rate * 100).toFixed(1)}%</strong><br>${z.injuries} injuries / ${z.count} days`);
    });
    rect.addEventListener('mouseleave', hideTooltip);

    el('text', { x: cx, y: y(z.rate) - 6, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: cssVar('--text') }, svg).textContent = (z.rate * 100).toFixed(1) + '%';
    el('text', { x: cx, y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600 }, svg).textContent = ZONE_LABELS[z.zone];
    el('text', { x: cx, y: H - margin.bottom + 28, 'text-anchor': 'middle', 'font-size': 8, fill: cssVar('--text-muted') }, svg).textContent = `n=${z.count}`;
  });

  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  container.appendChild(svg);
}

/**
 * Render a simple line chart for the optimizer projection.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {string[]} opts.labels
 * @param {number[]} opts.historical - historical ACWR values
 * @param {number[]} opts.projected - projected ACWR values
 * @param {number} [opts.height=280]
 */
export function renderOptimizerChart(container, opts) {
  const { labels, historical, projected, height = 280 } = opts;
  container.innerHTML = '';

  const W = 800;
  const H = height;
  const margin = { top: 20, right: 20, bottom: 40, left: 50 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'ACWR projection chart',
  });

  const allVals = [...historical, ...projected].filter((v) => v !== null && !Number.isNaN(v));
  const yMax = Math.max(2.0, ...allVals) * 1.1;
  const total = historical.length + projected.length;

  const x = (i) => margin.left + (i / Math.max(1, total - 1)) * iw;
  const y = (v) => margin.top + ih - (v / yMax) * ih;

  // Danger bands
  const bands = [
    { from: 0, to: 0.8, color: cssVar('--low-subtle') },
    { from: 0.8, to: 1.3, color: cssVar('--sweet-subtle') },
    { from: 1.3, to: 1.5, color: cssVar('--caution-subtle') },
    { from: 1.5, to: yMax, color: cssVar('--danger-subtle') },
  ];
  for (const band of bands) {
    const y1 = y(Math.min(band.to, yMax));
    const y2 = y(Math.max(band.from, 0));
    el('rect', { x: margin.left, y: y1, width: iw, height: Math.max(0, y2 - y1), fill: band.color, opacity: 0.5 }, svg);
  }

  // Zone lines
  for (const z of [0.8, 1.3, 1.5]) {
    if (z > yMax) continue;
    el('line', { x1: margin.left, y1: y(z), x2: W - margin.right, y2: y(z), stroke: cssVar('--chart-axis'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.5 }, svg);
  }

  // Divider between historical and projected
  const dividerX = x(historical.length - 0.5);
  el('line', { x1: dividerX, y1: margin.top, x2: dividerX, y2: H - margin.bottom, stroke: cssVar('--accent'), 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }, svg);
  el('text', { x: dividerX + 4, y: margin.top + 12, 'font-size': 9, fill: cssVar('--accent'), 'font-weight': 700 }, svg).textContent = 'PROJECTION';

  // Grid + y-axis
  for (let i = 0; i <= 4; i++) {
    const v = (i / 4) * yMax;
    const yy = y(v);
    el('line', { x1: margin.left, y1: yy, x2: W - margin.right, y2: yy, stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: margin.left - 6, y: yy + 3, 'text-anchor': 'end', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(1);
  }

  // Historical line (solid)
  const histPts = historical.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`)).filter(Boolean).join(' ');
  if (histPts) {
    el('polyline', { points: histPts, fill: 'none', stroke: cssVar('--text-secondary'), 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
  }

  // Projected line (accent, dashed)
  const projPts = [];
  // Connect from last historical point
  if (historical.length > 0 && historical[historical.length - 1] !== null) {
    projPts.push(`${x(historical.length - 1)},${y(historical[historical.length - 1])}`);
  }
  projected.forEach((v, i) => {
    if (v !== null && !Number.isNaN(v)) {
      projPts.push(`${x(historical.length + i)},${y(v)}`);
    }
  });
  if (projPts.length > 1) {
    el('polyline', { points: projPts.join(' '), fill: 'none', stroke: cssVar('--accent'), 'stroke-width': 2.5, 'stroke-dasharray': '6 3', 'stroke-linejoin': 'round' }, svg);
  }

  // Projected dots
  projected.forEach((v, i) => {
    if (v === null || Number.isNaN(v)) return;
    el('circle', { cx: x(historical.length + i), cy: y(v), r: 4, fill: cssVar('--accent') }, svg);
  });

  // X-axis labels: align every historical label with its data point,
  // then append +1d..+Nd for each projected day.
  const allLabels = [
    ...labels,
    ...Array(projected.length).fill(null).map((_, i) => `+${i + 1}d`),
  ];
  const labelEvery = Math.max(1, Math.floor(allLabels.length / 8));
  for (let i = 0; i < allLabels.length; i += labelEvery) {
    el('text', { x: x(i), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 8, fill: cssVar('--text-muted') }, svg).textContent = allLabels[i] || '';
  }
  // Always label the final projected day
  const lastIdx = allLabels.length - 1;
  if (lastIdx % labelEvery !== 0) {
    el('text', { x: x(lastIdx), y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 8, fill: cssVar('--text-muted') }, svg).textContent = allLabels[lastIdx] || '';
  }

  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  // Legend
  el('line', { x1: margin.left, y1: 12, x2: margin.left + 20, y2: 12, stroke: cssVar('--text-secondary'), 'stroke-width': 2 }, svg);
  el('text', { x: margin.left + 24, y: 15, 'font-size': 10, fill: cssVar('--text-secondary') }, svg).textContent = 'Historical';
  el('line', { x1: margin.left + 100, y1: 12, x2: margin.left + 120, y2: 12, stroke: cssVar('--accent'), 'stroke-width': 2, 'stroke-dasharray': '6 3' }, svg);
  el('text', { x: margin.left + 124, y: 15, 'font-size': 10, fill: cssVar('--text-secondary') }, svg).textContent = 'Projected';

  container.appendChild(svg);
}

/**
 * Render an empirical injury-rate bar chart with Wilson 95% CI whiskers.
 * Used for the real-runner ACWR band evidence panel.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {{label: string, count: number, injuries: number, rate: number, ciLow: number, ciHigh: number}[]} opts.bands
 * @param {number} [opts.height=300]
 */
export function renderEmpiricalInjuryRateChart(container, opts) {
  const { bands, height = 300 } = opts;
  container.innerHTML = '';
  if (!bands || bands.length === 0) return;

  const W = 800;
  const H = height;
  // Extra top headroom so the stacked value + Wilson + Cluster CI labels that
  // sit above the tallest bar stay fully inside the SVG (no top clipping).
  const margin = { top: 60, right: 20, bottom: 50, left: 60 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Empirical injury rate by ACWR band with 95% Wilson and athlete-clustered bootstrap confidence intervals, 74 real runners',
  });

  // Y domain: 0 to max CI high (Wilson or cluster) * 1.15
  const maxVal = Math.max(...bands.map((b) => Math.max(b.ciHigh, b.clusterCiHigh ?? 0))) * 1.15;
  const y = (v) => margin.top + ih - (v / maxVal) * ih;

  // Grid + y-axis labels (as percentages)
  for (let i = 0; i <= 4; i++) {
    const v = (i / 4) * maxVal;
    const yy = y(v);
    el('line', { x1: margin.left, y1: yy, x2: W - margin.right, y2: yy, stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: margin.left - 6, y: yy + 3, 'text-anchor': 'end', 'font-size': 10, fill: cssVar('--text-muted') }, svg).textContent = (v * 100).toFixed(1) + '%';
  }

  const bandW = iw / bands.length;
  const barW = Math.min(100, bandW * 0.5);

  const bandColors = [
    cssVar('--low'),
    cssVar('--sweet'),
    cssVar('--caution'),
    cssVar('--danger'),
  ];

  bands.forEach((b, i) => {
    const cx = margin.left + i * bandW + bandW / 2;
    const color = bandColors[i % bandColors.length];

    // Bar
    const barH = (b.rate / maxVal) * ih;
    const bar = el('rect', {
      x: cx - barW / 2, y: y(b.rate), width: barW, height: Math.max(0, barH),
      fill: color, rx: 3, opacity: 0.85,
      'data-role': 'empirical-bar',
      'data-band': b.label,
      tabindex: 0,
      role: 'img',
      'aria-label': `ACWR band ${b.label}: injury rate ${(b.rate * 100).toFixed(2)} percent, 95% Wilson CI ${(b.ciLow * 100).toFixed(2)} to ${(b.ciHigh * 100).toFixed(2)} percent, 95% cluster bootstrap CI ${(b.clusterCiLow * 100).toFixed(2)} to ${(b.clusterCiHigh * 100).toFixed(2)} percent, ${b.injuries} injuries in ${b.count} event-days`,
    }, svg);

    // Wilson CI whisker: vertical line from ciLow to ciHigh (solid, left-offset)
    const whiskerTop = y(b.ciHigh);
    const whiskerBot = y(b.ciLow);
    const wilsonOffset = -barW * 0.15;
    el('line', {
      x1: cx + wilsonOffset, y1: whiskerTop, x2: cx + wilsonOffset, y2: whiskerBot,
      stroke: cssVar('--text'), 'stroke-width': 2,
      'data-role': 'ci-whisker',
    }, svg);
    // Wilson CI caps (horizontal ticks at top and bottom)
    const capW = barW * 0.2;
    el('line', {
      x1: cx + wilsonOffset - capW, y1: whiskerTop, x2: cx + wilsonOffset + capW, y2: whiskerTop,
      stroke: cssVar('--text'), 'stroke-width': 2,
      'data-role': 'ci-cap-top',
    }, svg);
    el('line', {
      x1: cx + wilsonOffset - capW, y1: whiskerBot, x2: cx + wilsonOffset + capW, y2: whiskerBot,
      stroke: cssVar('--text'), 'stroke-width': 2,
      'data-role': 'ci-cap-bot',
    }, svg);

    // Cluster bootstrap CI whisker: dashed line, right-offset
    if (b.clusterCiLow != null && b.clusterCiHigh != null) {
      const clusterTop = y(b.clusterCiHigh);
      const clusterBot = y(b.clusterCiLow);
      const clusterOffset = barW * 0.15;
      el('line', {
        x1: cx + clusterOffset, y1: clusterTop, x2: cx + clusterOffset, y2: clusterBot,
        stroke: cssVar('--text-secondary'), 'stroke-width': 2, 'stroke-dasharray': '4 3',
        'data-role': 'cluster-ci-whisker',
      }, svg);
      el('line', {
        x1: cx + clusterOffset - capW, y1: clusterTop, x2: cx + clusterOffset + capW, y2: clusterTop,
        stroke: cssVar('--text-secondary'), 'stroke-width': 2, 'stroke-dasharray': '4 3',
        'data-role': 'cluster-ci-cap-top',
      }, svg);
      el('line', {
        x1: cx + clusterOffset - capW, y1: clusterBot, x2: cx + clusterOffset + capW, y2: clusterBot,
        stroke: cssVar('--text-secondary'), 'stroke-width': 2, 'stroke-dasharray': '4 3',
        'data-role': 'cluster-ci-cap-bot',
      }, svg);
    }

    // Point estimate marker (small diamond on the bar top)
    el('circle', {
      cx, cy: y(b.rate), r: 4,
      fill: cssVar('--text'), stroke: cssVar('--bg-elevated'), 'stroke-width': 1.5,
      'data-role': 'ci-point',
    }, svg);

    // Stack the value and both CI labels on separate centered lines above the
    // bar so the Wilson (W[...]) and Cluster (C[...]) ranges never overlap and
    // the top line clears the SVG top edge.
    const hasCluster = b.clusterCiLow != null && b.clusterCiHigh != null;
    const barTop = hasCluster ? Math.min(whiskerTop, y(b.clusterCiHigh)) : whiskerTop;

    // Value label (bottom line, closest to the bar)
    el('text', {
      x: cx, y: barTop - 12, 'text-anchor': 'middle',
      'font-size': 11, 'font-weight': 700, fill: cssVar('--text'),
    }, svg).textContent = (b.rate * 100).toFixed(2) + '%';

    // Wilson CI label (middle line)
    el('text', {
      x: cx, y: barTop - 30, 'text-anchor': 'middle',
      'font-size': 8, fill: cssVar('--text-muted'),
    }, svg).textContent = `W[${(b.ciLow * 100).toFixed(2)}-${(b.ciHigh * 100).toFixed(2)}]`;

    // Cluster CI label (top line, if present)
    if (hasCluster) {
      el('text', {
        x: cx, y: barTop - 46, 'text-anchor': 'middle',
        'font-size': 8, fill: cssVar('--text-muted'),
      }, svg).textContent = `C[${(b.clusterCiLow * 100).toFixed(2)}-${(b.clusterCiHigh * 100).toFixed(2)}]`;
    }

    // X-axis band label
    el('text', {
      x: cx, y: H - margin.bottom + 18, 'text-anchor': 'middle',
      'font-size': 11, 'font-weight': 600, fill: cssVar('--text-secondary'),
    }, svg).textContent = b.label;

    // Count label below band label
    el('text', {
      x: cx, y: H - margin.bottom + 32, 'text-anchor': 'middle',
      'font-size': 8, fill: cssVar('--text-muted'),
    }, svg).textContent = `n=${b.count.toLocaleString('en-US')}`;

    // Tooltip on hover and focus
    const tooltipHtml = `<strong>ACWR ${escapeHtml(b.label)}</strong><br>`
      + `Injury rate: <strong>${(b.rate * 100).toFixed(2)}%</strong><br>`
      + `95% Wilson CI: [${(b.ciLow * 100).toFixed(2)}%, ${(b.ciHigh * 100).toFixed(2)}%]<br>`
      + `95% Cluster Bootstrap CI: [${(b.clusterCiLow * 100).toFixed(2)}%, ${(b.clusterCiHigh * 100).toFixed(2)}%]<br>`
      + `${b.injuries} injuries / ${b.count.toLocaleString('en-US')} event-days`;
    bar.addEventListener('mousemove', (evt) => showTooltip(evt, tooltipHtml));
    bar.addEventListener('mouseleave', hideTooltip);
    bar.addEventListener('focus', (evt) => {
      const rect = bar.getBoundingClientRect();
      showTooltip({ clientX: rect.left + rect.width / 2, clientY: rect.top }, tooltipHtml);
    });
    bar.addEventListener('blur', hideTooltip);
  });

  // Axis lines
  el('line', { x1: margin.left, y1: margin.top, x2: margin.left, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  // Y-axis title
  const yLabel = el('text', {
    x: 14, y: margin.top + ih / 2, 'text-anchor': 'middle',
    'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600,
    transform: `rotate(-90 14 ${margin.top + ih / 2})`,
  }, svg);
  yLabel.textContent = 'Injury Rate';

  container.appendChild(svg);
}

/**
 * Render a horizontal AUC comparison strip with 95% CI bars.
 * Shows point estimates and confidence intervals side by side against chance.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {{label: string, auc: number, ciLow: number, ciHigh: number, color?: string}[]} opts.entries
 * @param {number} [opts.chance=0.5] - chance reference line value
 * @param {number} [opts.height=200]
 */
export function renderAUCComparisonStrip(container, opts) {
  const { entries, chance = 0.5, height = 200 } = opts;
  container.innerHTML = '';
  if (!entries || entries.length === 0) return;

  const W = 800;
  const H = height;
  const margin = { top: 20, right: 30, bottom: 40, left: 180 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'AUC comparison strip with 95% confidence intervals versus chance',
  });

  // X domain: 0.4 to 0.65 (covers all AUCs and CIs with padding)
  const xMin = 0.40;
  const xMax = 0.65;
  const x = (v) => margin.left + ((v - xMin) / (xMax - xMin)) * iw;

  // Grid + x-axis labels
  for (let i = 0; i <= 5; i++) {
    const v = xMin + (i / 5) * (xMax - xMin);
    const xx = x(v);
    el('line', { x1: xx, y1: margin.top, x2: xx, y2: H - margin.bottom, stroke: cssVar('--chart-grid'), 'stroke-width': 1 }, svg);
    el('text', { x: xx, y: H - margin.bottom + 16, 'text-anchor': 'middle', 'font-size': 9, fill: cssVar('--text-muted') }, svg).textContent = v.toFixed(2);
  }

  // Chance reference line
  el('line', {
    x1: x(chance), y1: margin.top, x2: x(chance), y2: H - margin.bottom,
    stroke: cssVar('--text-muted'), 'stroke-width': 1.5, 'stroke-dasharray': '5 4',
    'data-role': 'chance-line',
  }, svg);
  el('text', {
    x: x(chance), y: margin.top - 6, 'text-anchor': 'middle',
    'font-size': 9, 'font-weight': 700, fill: cssVar('--text-muted'),
  }, svg).textContent = 'Chance 0.500';

  const rowH = ih / entries.length;
  const barH = Math.min(28, rowH * 0.5);

  entries.forEach((entry, i) => {
    const cy = margin.top + i * rowH + rowH / 2;
    const color = entry.color || cssVar('--accent');

    // Row label (left of chart), wrapped onto up to two lines so long labels
    // stay inside the left margin instead of clipping off the SVG edge.
    const labelLines = wrapAxisLabel(entry.label);
    const lineH = 13;
    const labelStartY = cy + 3 - ((labelLines.length - 1) * lineH) / 2;
    labelLines.forEach((line, li) => {
      el('text', {
        x: margin.left - 8, y: labelStartY + li * lineH, 'text-anchor': 'end',
        'font-size': 11, 'font-weight': 600, fill: cssVar('--text-secondary'),
      }, svg).textContent = line;
    });

    // CI bar (horizontal line from ciLow to ciHigh)
    el('line', {
      x1: x(entry.ciLow), y1: cy, x2: x(entry.ciHigh), y2: cy,
      stroke: color, 'stroke-width': barH, 'stroke-linecap': 'round',
      opacity: 0.35,
      'data-role': 'auc-ci-bar',
      'data-label': entry.label,
    }, svg);

    // CI caps
    el('line', {
      x1: x(entry.ciLow), y1: cy - barH / 2, x2: x(entry.ciLow), y2: cy + barH / 2,
      stroke: color, 'stroke-width': 2,
      'data-role': 'auc-ci-cap',
    }, svg);
    el('line', {
      x1: x(entry.ciHigh), y1: cy - barH / 2, x2: x(entry.ciHigh), y2: cy + barH / 2,
      stroke: color, 'stroke-width': 2,
      'data-role': 'auc-ci-cap',
    }, svg);

    // Point estimate marker
    const dot = el('circle', {
      cx: x(entry.auc), cy, r: 7,
      fill: color, stroke: cssVar('--bg-elevated'), 'stroke-width': 2,
      'data-role': 'auc-point',
      tabindex: 0,
      role: 'img',
      'aria-label': `${entry.label}: AUC ${entry.auc.toFixed(3)}, 95% CI ${entry.ciLow.toFixed(3)} to ${entry.ciHigh.toFixed(3)}`,
    }, svg);

    // Value label to the right of the CI bar
    el('text', {
      x: x(entry.ciHigh) + 10, y: cy + 3,
      'font-size': 10, 'font-weight': 700, fill: cssVar('--text'),
    }, svg).textContent = `${entry.auc.toFixed(3)} [${entry.ciLow.toFixed(3)}-${entry.ciHigh.toFixed(3)}]`;

    const tooltipHtml = `<strong>${escapeHtml(entry.label)}</strong><br>`
      + `AUC: <strong>${entry.auc.toFixed(3)}</strong><br>`
      + `95% CI: [${entry.ciLow.toFixed(3)}, ${entry.ciHigh.toFixed(3)}]`;
    dot.addEventListener('mousemove', (evt) => showTooltip(evt, tooltipHtml));
    dot.addEventListener('mouseleave', hideTooltip);
    dot.addEventListener('focus', (evt) => {
      const rect = dot.getBoundingClientRect();
      showTooltip({ clientX: rect.left + rect.width / 2, clientY: rect.top }, tooltipHtml);
    });
    dot.addEventListener('blur', hideTooltip);
  });

  // Axis line at bottom
  el('line', { x1: margin.left, y1: H - margin.bottom, x2: W - margin.right, y2: H - margin.bottom, stroke: cssVar('--chart-axis'), 'stroke-width': 1 }, svg);

  // X-axis title
  el('text', {
    x: margin.left + iw / 2, y: H - 4, 'text-anchor': 'middle',
    'font-size': 10, fill: cssVar('--text-secondary'), 'font-weight': 600,
  }, svg).textContent = 'AUC';

  container.appendChild(svg);
}
