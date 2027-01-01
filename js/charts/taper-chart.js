/**
 * Safe-DOM SVG Chart Renderer for the Pre-Race Taper Simulator
 *
 * All elements are constructed via document.createElementNS and textContent.
 * Zero innerHTML with dynamic data. Zero external dependencies.
 */

const NS = 'http://www.w3.org/2000/svg';

/** ACWR safe zone constants (match engine/ewma.js acwrZone boundaries). */
const ACWR_SAFE_MIN = 0.8;
const ACWR_SAFE_MAX = 1.3;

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

/** Format a number for display. */
function fmt(v, decimals = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return 'N/A';
  return v.toFixed(decimals);
}

/**
 * Render the taper projection chart.
 * Shows day-by-day acute load (EWMA), chronic load (EWMA), and ACWR with
 * the 0.8-1.3 safe zone band highlighted. Race day is marked with a vertical line.
 *
 * @param {HTMLElement} container - target element (cleared via replaceChildren)
 * @param {object} opts
 * @param {object} opts.projection - result from computeTaperProjection()
 * @param {number[]} opts.historicalAcwr - trailing historical ACWR values for context
 * @param {number} [opts.height=340]
 */
export function renderTaperChart(container, opts) {
  const { projection, historicalAcwr = [], height = 340 } = opts;
  // Safe clear: replaceChildren removes all children without innerHTML
  container.replaceChildren();
  if (!projection || !projection.days || projection.days.length === 0) return;

  const days = projection.days;
  const n = days.length;
  const W = 800;
  const H = height;
  const margin = { top: 24, right: 60, bottom: 48, left: 56 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top - margin.bottom;

  const svg = el('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Taper projection chart for ${projection.strategy.label} over ${n} days`,
  });

  // Build combined data: trailing 7 historical ACWR + projection days
  const histSlice = historicalAcwr.slice(-7);
  const totalPoints = histSlice.length + n;

  // Collect ACWR values for y-domain
  const allAcwr = [
    ...histSlice.filter((v) => v !== null && !Number.isNaN(v)),
    ...days.map((d) => d.acwr).filter((v) => v !== null && !Number.isNaN(v)),
  ];
  const acwrMax = Math.max(2.0, ...allAcwr) * 1.1;
  const acwrMin = 0;

  // Collect load values for the secondary y-domain (right axis)
  const allLoads = days.flatMap((d) => [d.acuteLoad, d.chronicLoad]);
  const loadMax = Math.max(1, ...allLoads) * 1.15;

  const x = (i) => margin.left + (i / Math.max(1, totalPoints - 1)) * iw;
  const yAcwr = (v) => margin.top + ih - ((v - acwrMin) / (acwrMax - acwrMin)) * ih;
  const yLoad = (v) => margin.top + ih - (v / loadMax) * ih;

  // --- ACWR safe zone band (0.8 to 1.3) ---
  const bandTop = yAcwr(Math.min(ACWR_SAFE_MAX, acwrMax));
  const bandBot = yAcwr(Math.max(ACWR_SAFE_MIN, acwrMin));
  el('rect', {
    x: margin.left,
    y: bandTop,
    width: iw,
    height: Math.max(0, bandBot - bandTop),
    fill: cssVar('--sweet-subtle'),
    opacity: 0.6,
    'data-role': 'safe-zone-band',
  }, svg);

  // Right-edge label lane. Safe-zone markers, the danger marker, and the
  // load-axis ticks all share one x lane while their y positions come from
  // two independent scales (ACWR left, load right). Collect every label
  // first, then run one deterministic separation pass before drawing so no
  // two right-edge labels ever overlap or clip outside the plot band.
  const RIGHT_LANE_X = W - margin.right + 4;
  const MIN_LABEL_GAP = 14; // minimum px between right-lane label baselines
  const rightLaneLabels = [];

  // Safe zone boundary lines
  for (const z of [ACWR_SAFE_MIN, ACWR_SAFE_MAX]) {
    if (z > acwrMax) continue;
    el('line', {
      x1: margin.left, y1: yAcwr(z), x2: W - margin.right, y2: yAcwr(z),
      stroke: cssVar('--sweet'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.7,
    }, svg);
    rightLaneLabels.push({
      text: z.toFixed(1), y: yAcwr(z) + 3, fs: 10,
      fill: cssVar('--text-muted'), weight: 600,
    });
  }

  // Danger zone line at 1.5
  if (acwrMax > 1.5) {
    el('line', {
      x1: margin.left, y1: yAcwr(1.5), x2: W - margin.right, y2: yAcwr(1.5),
      stroke: cssVar('--danger'), 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.5,
    }, svg);
    rightLaneLabels.push({
      text: '1.5', y: yAcwr(1.5) + 3, fs: 10,
      fill: cssVar('--danger'), weight: 600,
    });
  }

  // Grid lines + left y-axis labels (ACWR)
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = acwrMin + (i / yTicks) * (acwrMax - acwrMin);
    const yy = yAcwr(val);
    el('line', {
      x1: margin.left, y1: yy, x2: W - margin.right, y2: yy,
      stroke: cssVar('--chart-grid'), 'stroke-width': 1,
    }, svg);
    el('text', {
      x: margin.left - 6, y: yy + 3, 'text-anchor': 'end',
      'font-size': 10, fill: cssVar('--text-muted'),
    }, svg, val.toFixed(1));
  }

  // Right y-axis labels (load in AU) join the same right-edge lane.
  for (let i = 0; i <= yTicks; i++) {
    const val = (i / yTicks) * loadMax;
    rightLaneLabels.push({
      text: Math.round(val).toString(), y: yLoad(val) + 3, fs: 9,
      fill: cssVar('--text-muted'), weight: 400,
    });
  }

  // Deterministic vertical separation for the shared right-edge lane:
  // sort by desired baseline, enforce the minimum gap, then clamp inside
  // the plot band so labels never overlap and never clip top or bottom.
  const laneTop = margin.top + 3;
  const laneBot = H - margin.bottom + 3;
  rightLaneLabels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < rightLaneLabels.length; i++) {
    const minY = rightLaneLabels[i - 1].y + MIN_LABEL_GAP;
    if (rightLaneLabels[i].y < minY) rightLaneLabels[i].y = minY;
  }
  if (rightLaneLabels.length > 0 && rightLaneLabels[rightLaneLabels.length - 1].y > laneBot) {
    rightLaneLabels[rightLaneLabels.length - 1].y = laneBot;
    for (let i = rightLaneLabels.length - 2; i >= 0; i--) {
      const maxY = rightLaneLabels[i + 1].y - MIN_LABEL_GAP;
      if (rightLaneLabels[i].y > maxY) rightLaneLabels[i].y = maxY;
    }
  }
  for (const label of rightLaneLabels) {
    if (label.y < laneTop) label.y = laneTop;
    el('text', {
      x: RIGHT_LANE_X, y: label.y,
      'font-size': label.fs, fill: label.fill, 'font-weight': label.weight,
    }, svg, label.text);
  }

  // X-axis day labels
  const labelEvery = Math.max(1, Math.floor(totalPoints / 8));
  for (let i = 0; i < totalPoints; i += labelEvery) {
    const isHist = i < histSlice.length;
    const dayNum = isHist ? i - histSlice.length + 1 : i - histSlice.length + 1;
    const label = isHist ? `H${histSlice.length - i}` : `D${dayNum}`;
    el('text', {
      x: x(i), y: H - margin.bottom + 16, 'text-anchor': 'middle',
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg, label);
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

  // Race day vertical marker. The label is end-anchored at the marker so
  // its box stops at the plot's right edge and can never reach the
  // right-label lane (a centered label would extend into the lane and
  // collide with the top load tick).
  const raceDayX = x(totalPoints - 1);
  el('line', {
    x1: raceDayX, y1: margin.top, x2: raceDayX, y2: H - margin.bottom,
    stroke: cssVar('--accent'), 'stroke-width': 2, 'stroke-dasharray': '6 3',
    'data-role': 'race-day-marker',
  }, svg);
  el('text', {
    x: raceDayX, y: margin.top - 8, 'text-anchor': 'end',
    'font-size': 10, fill: cssVar('--accent'), 'font-weight': 700,
  }, svg, 'RACE DAY');

  // Historical ACWR line (muted, dashed)
  if (histSlice.length > 0) {
    const histPts = [];
    for (let i = 0; i < histSlice.length; i++) {
      const v = histSlice[i];
      if (v === null || Number.isNaN(v)) continue;
      histPts.push(`${x(i)},${yAcwr(v)}`);
    }
    if (histPts.length >= 2) {
      el('polyline', {
        points: histPts.join(' '),
        fill: 'none',
        stroke: cssVar('--text-muted'),
        'stroke-width': 1.5,
        'stroke-dasharray': '3 3',
        'stroke-linejoin': 'round',
        opacity: 0.6,
        'data-role': 'historical-acwr',
      }, svg);
    }
  }

  // Projected ACWR line (primary, accent color)
  const acwrPts = [];
  for (let i = 0; i < n; i++) {
    const v = days[i].acwr;
    if (v === null || Number.isNaN(v)) continue;
    acwrPts.push(`${x(histSlice.length + i)},${yAcwr(v)}`);
  }
  // Connect from last historical point to first projection point
  if (histSlice.length > 0 && acwrPts.length > 0) {
    const lastHist = histSlice[histSlice.length - 1];
    if (lastHist !== null && !Number.isNaN(lastHist)) {
      acwrPts.unshift(`${x(histSlice.length - 1)},${yAcwr(lastHist)}`);
    }
  }
  if (acwrPts.length >= 2) {
    el('polyline', {
      points: acwrPts.join(' '),
      fill: 'none',
      stroke: cssVar('--accent'),
      'stroke-width': 2.5,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      'data-role': 'projected-acwr',
    }, svg);
  }

  // Acute load line (danger color, right axis)
  const acutePts = [];
  for (let i = 0; i < n; i++) {
    acutePts.push(`${x(histSlice.length + i)},${yLoad(days[i].acuteLoad)}`);
  }
  if (acutePts.length >= 2) {
    el('polyline', {
      points: acutePts.join(' '),
      fill: 'none',
      stroke: cssVar('--caution'),
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-dasharray': '6 3',
      'data-role': 'acute-load',
    }, svg);
  }

  // Chronic load line (low/blue color, right axis)
  const chronicPts = [];
  for (let i = 0; i < n; i++) {
    chronicPts.push(`${x(histSlice.length + i)},${yLoad(days[i].chronicLoad)}`);
  }
  if (chronicPts.length >= 2) {
    el('polyline', {
      points: chronicPts.join(' '),
      fill: 'none',
      stroke: cssVar('--low'),
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-dasharray': '2 3',
      'data-role': 'chronic-load',
    }, svg);
  }

  // Data point circles on projected ACWR
  for (let i = 0; i < n; i++) {
    const v = days[i].acwr;
    if (v === null || Number.isNaN(v)) continue;
    const zone = days[i].acwrZone;
    const dotColor = zone === 'sweet' ? cssVar('--sweet')
      : zone === 'danger' ? cssVar('--danger')
      : zone === 'caution' ? cssVar('--caution')
      : cssVar('--low');
    el('circle', {
      cx: x(histSlice.length + i),
      cy: yAcwr(v),
      r: 4,
      fill: dotColor,
      stroke: cssVar('--bg'),
      'stroke-width': 1.5,
      'data-role': 'acwr-dot',
      'data-day': days[i].day,
      'data-acwr': v.toFixed(3),
      'data-zone': zone,
    }, svg);
  }

  // Legend
  const legendY = H - 8;
  const legendItems = [
    { label: 'ACWR (left)', color: cssVar('--accent'), dash: null },
    { label: 'Acute load (right)', color: cssVar('--caution'), dash: '6 3' },
    { label: 'Chronic load (right)', color: cssVar('--low'), dash: '2 3' },
    { label: 'Planning band 0.8-1.3', color: cssVar('--sweet-subtle'), dash: null, isBand: true },
  ];
  let lx = margin.left;
  for (const item of legendItems) {
    if (item.isBand) {
      el('rect', { x: lx, y: legendY - 8, width: 16, height: 10, fill: item.color, opacity: 0.6 }, svg);
    } else {
      el('line', {
        x1: lx, y1: legendY - 3, x2: lx + 16, y2: legendY - 3,
        stroke: item.color, 'stroke-width': 2,
        'stroke-dasharray': item.dash || 'none',
      }, svg);
    }
    const textEl = el('text', {
      x: lx + 20, y: legendY,
      'font-size': 9, fill: cssVar('--text-muted'),
    }, svg, item.label);
    lx += 20 + item.label.length * 5.5 + 16;
  }

  container.appendChild(svg);
}
