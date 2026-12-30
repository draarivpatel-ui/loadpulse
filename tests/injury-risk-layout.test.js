import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  renderEmpiricalInjuryRateChart,
  renderAUCComparisonStrip,
} from '../js/charts/charts.js';
import { wilsonCI } from '../js/data/wilson.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');

/* ============================================================
   Minimal SVG DOM shim so the real chart renderers run in Node.
   Captures every created element so tests can measure text geometry.
   ============================================================ */

function makeDom() {
  const nodes = [];
  function makeNode(tag) {
    const node = {
      tag,
      attrs: {},
      children: [],
      textContent: '',
      style: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; },
    };
    nodes.push(node);
    return node;
  }
  const doc = {
    documentElement: { tag: 'html' },
    body: makeNode('body'),
    createElementNS: (ns, tag) => makeNode(tag),
    createElement: (tag) => makeNode(tag),
  };
  return { nodes, doc };
}

function renderChart(fn) {
  const { nodes, doc } = makeDom();
  const savedDoc = globalThis.document;
  const savedGcs = globalThis.getComputedStyle;
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#000000' });
  const container = { innerHTML: '', children: [], appendChild(c) { this.children.push(c); return c; } };
  try {
    fn(container);
  } finally {
    globalThis.document = savedDoc;
    globalThis.getComputedStyle = savedGcs;
  }
  return nodes;
}

/* ============================================================
   Text geometry model. SVG text width is estimated with a
   conservative average glyph advance so overlap / clipping checks
   are stable in Node (the browser pass is the ground truth).
   ============================================================ */

const CHAR_W = 0.6; // average glyph advance as a fraction of font-size

function estimateWidth(text, fs) {
  return [...String(text)].length * fs * CHAR_W;
}

function textBox(node) {
  const fs = parseFloat(node.attrs['font-size'] || '10');
  const x = parseFloat(node.attrs.x || '0');
  const y = parseFloat(node.attrs.y || '0');
  const anchor = node.attrs['text-anchor'] || 'start';
  const w = estimateWidth(node.textContent, fs);
  let left;
  if (anchor === 'middle') left = x - w / 2;
  else if (anchor === 'end') left = x - w;
  else left = x;
  return {
    text: node.textContent,
    x, y, fs, anchor,
    left,
    right: left + w,
    top: y - fs,          // approx ascender above the baseline
    bottom: y + fs * 0.3, // approx descender below the baseline
    transformed: Boolean(node.attrs.transform),
  };
}

function getTexts(nodes) {
  return nodes.filter((n) => n.tag === 'text').map(textBox);
}

function boxesOverlap(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/* ============================================================
   Real data mirrors what main.js renderEmpiricalEvidencePanel
   feeds to the two charts.
   ============================================================ */

function buildBands() {
  return REAL_RUNNERS_SUMMARY.acwrBands.map((b) => {
    const ci = wilsonCI(b.injuries, b.count);
    return {
      label: b.label,
      count: b.count,
      injuries: b.injuries,
      rate: b.rate,
      ciLow: ci.low,
      ciHigh: ci.high,
      clusterCiLow: b.clusterCi95Low,
      clusterCiHigh: b.clusterCi95High,
    };
  });
}

function buildaucEntries() {
  const s = REAL_RUNNERS_SUMMARY;
  const m = s.matchedComparison;
  return [
    { label: 'Uncoupled Ratio (matched rows)', auc: m.ratioAuc, ciLow: m.ratioCi95Low, ciHigh: m.ratioCi95High, color: '#aa0000' },
    { label: 'Raw Last-Week km (matched rows)', auc: m.kmAuc, ciLow: m.kmCi95Low, ciHigh: m.kmCi95High, color: '#00aa00' },
    { label: 'Raw Last-Week km (all rows)', auc: s.lastWeekKm.auc, ciLow: s.lastWeekKm.ci95Low, ciHigh: s.lastWeekKm.ci95High, color: '#0000aa' },
  ];
}

function nearestByX(from, candidates) {
  let best = null;
  let bestDx = Infinity;
  for (const c of candidates) {
    const dx = Math.abs(c.x - from.x);
    if (dx < bestDx) { bestDx = dx; best = c; }
  }
  return { best, bestDx };
}

/* ============================================================
   Bug 1: ACWR band bar chart - Wilson (W[...]) and Cluster (C[...])
   CI labels must not overlap and must not clip at the top.
   ============================================================ */

describe('Injury Risk: ACWR band chart CI label layout', () => {
  const bands = buildBands();
  const nodes = renderChart((c) => renderEmpiricalInjuryRateChart(c, { bands }));
  const texts = getTexts(nodes);
  const wLabels = texts.filter((t) => t.text.startsWith('W['));
  const cLabels = texts.filter((t) => t.text.startsWith('C['));

  test('renders one Wilson and one Cluster CI label per band', () => {
    assert.equal(wLabels.length, bands.length, 'expected one W[...] label per band');
    assert.equal(cLabels.length, bands.length, 'expected one C[...] label per band');
  });

  test('W and C labels for each bar sit on vertically separated lines (>= 13px)', () => {
    for (const w of wLabels) {
      const { best } = nearestByX(w, cLabels);
      const dy = Math.abs(w.y - best.y);
      assert.ok(
        dy >= 13,
        `W"${w.text}" (y=${w.y.toFixed(1)}) and C"${best.text}" (y=${best.y.toFixed(1)}) are only ${dy.toFixed(1)}px apart; need >= 13px line spacing`,
      );
    }
  });

  test('W and C labels are centered on the same x above each bar', () => {
    for (const w of wLabels) {
      const { best, bestDx } = nearestByX(w, cLabels);
      assert.ok(
        bestDx < 1,
        `W"${w.text}" (x=${w.x.toFixed(1)}) and C"${best.text}" (x=${best.x.toFixed(1)}) are not centered together (dx=${bestDx.toFixed(1)})`,
      );
    }
  });

  test('no two text elements in the chart overlap', () => {
    const solid = texts.filter((t) => !t.transformed);
    for (let i = 0; i < solid.length; i++) {
      for (let j = i + 1; j < solid.length; j++) {
        assert.ok(
          !boxesOverlap(solid[i], solid[j]),
          `"${solid[i].text}" overlaps "${solid[j].text}"`,
        );
      }
    }
  });

  test('every label sits inside the SVG with top headroom >= 16 (no top clipping)', () => {
    for (const t of texts) {
      assert.ok(
        t.top >= 16,
        `"${t.text}" top=${t.top.toFixed(1)} is above the 16px headroom line (clipped at top)`,
      );
    }
  });
});

/* ============================================================
   Bug 3: AUC comparison strip - Y-axis row labels must not clip
   off the left edge of the SVG.
   ============================================================ */

describe('Injury Risk: AUC comparison strip left margin', () => {
  const entries = buildaucEntries();
  const nodes = renderChart((c) => renderAUCComparisonStrip(c, { entries, chance: 0.5 }));
  const texts = getTexts(nodes);

  test('every text element bbox left edge is >= 4 inside the SVG (no left clipping)', () => {
    for (const t of texts) {
      assert.ok(
        t.left >= 4,
        `"${t.text}" left=${t.left.toFixed(1)} clips off the left edge (need >= 4)`,
      );
    }
  });

  test('row labels stay readable (no single label line exceeds the left margin)', () => {
    const rowLabels = texts.filter((t) => t.anchor === 'end');
    assert.ok(rowLabels.length >= entries.length, 'expected one row label per entry');
    for (const t of rowLabels) {
      assert.ok(t.left >= 4, `row label "${t.text}" left=${t.left.toFixed(1)} < 4`);
    }
  });

  test('chart container CSS keeps SVGs responsive (width 100%, max-width 100%)', () => {
    const m = STYLES_CSS.match(/\.chart-container svg\s*\{[^}]*\}/);
    assert.ok(m, 'expected a .chart-container svg rule');
    assert.ok(/width:\s*100%/.test(m[0]), 'svg should be width:100%');
    assert.ok(/max-width:\s*100%/.test(m[0]), 'svg should be max-width:100%');
    assert.ok(/height:\s*auto/.test(m[0]), 'svg should be height:auto');
  });
});

/* ============================================================
   Bug 2: Injury Risk data tables need a visible scroll affordance
   on narrow screens (hint caption + right-edge fade) so clipped
   columns are discoverable.
   ============================================================ */

describe('Injury Risk: table scroll affordance', () => {
  test('styles.css defines a .table-scroll-hint caption style', () => {
    assert.ok(
      STYLES_CSS.includes('.table-scroll-hint'),
      'styles.css should define a .table-scroll-hint caption style',
    );
  });

  test('styles.css shows the scroll hint on narrow screens (<= 640px)', () => {
    const hintBlock = STYLES_CSS.match(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.table-scroll-hint/);
    assert.ok(
      hintBlock,
      'expected .table-scroll-hint to be revealed inside a max-width:640px media query',
    );
  });

  test('styles.css adds a right-edge scroll-fade cue for wide tables', () => {
    assert.ok(
      STYLES_CSS.includes('table-scroll-fade'),
      'styles.css should define a --table-scroll-fade cue for scrollable tables',
    );
  });

  test('main.js renders a "Swipe for all columns" hint for Injury Risk tables', () => {
    assert.ok(
      MAIN_JS.includes('Swipe for all columns'),
      'main.js should render a Swipe-for-all-columns hint caption',
    );
    assert.ok(
      MAIN_JS.includes('table-scroll-hint'),
      'main.js should tag the hint with the table-scroll-hint class',
    );
  });

  test('comparison table headers keep white-space: nowrap (intact inside scroller)', () => {
    const th = STYLES_CSS.match(/\.comparison-table th\s*\{[^}]*\}/);
    assert.ok(th, 'expected a .comparison-table th rule');
    assert.ok(/white-space:\s*nowrap/.test(th[0]), 'table headers should be white-space:nowrap');
  });
});
