import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { renderTaperChart } from '../js/charts/taper-chart.js';

/* ============================================================
   Minimal SVG DOM shim so the real taper chart renderer runs in
   Node. Captures every created element so tests can measure text
   geometry. Mirrors the shim in injury-risk-layout.test.js.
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
  const container = {
    children: [],
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren() { this.children.length = 0; },
  };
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
  };
}

function boxesOverlap(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/* ============================================================
   Chart geometry constants (must match js/charts/taper-chart.js
   default 800x340 layout). Every right-edge annotation and tick
   label shares one x lane at LANE_X; their y positions come from
   two independent scales (ACWR left scale, load right scale).
   ============================================================ */

const W = 800;
const H = 340;
const MARGIN = { top: 24, right: 60, bottom: 48, left: 56 };
const LANE_X = W - MARGIN.right + 4; // 744
const DAY_ROW_Y = H - MARGIN.bottom + 16; // x-axis day labels baseline
const DAY_ROW_TOP = DAY_ROW_Y - 9;        // day labels are font-size 9

function rightLaneLabels(nodes) {
  return nodes
    .filter((n) => n.tag === 'text' && parseFloat(n.attrs.x || '0') === LANE_X)
    .map(textBox);
}

/* ============================================================
   Synthetic projection builder. The renderer only reads
   projection.strategy.label and per-day acwr / acuteLoad /
   chronicLoad / day / acwrZone, so a minimal object is enough.
   ============================================================ */

function makeProjection(acwrValues, loads) {
  const days = acwrValues.map((v, i) => ({
    day: i + 1,
    plannedLoad: loads[i],
    acuteLoad: loads[i],
    chronicLoad: loads[i] * 0.85,
    acwr: v,
    acwrZone: v >= 1.5 ? 'danger' : v > 1.3 ? 'caution' : v >= 0.8 ? 'sweet' : 'low',
  }));
  return { strategy: { label: 'Test Strategy' }, days };
}

function assertRightLaneClean(nodes, context) {
  const labels = rightLaneLabels(nodes);
  assert.ok(labels.length > 0, `${context}: expected right-edge labels`);

  // No two right-edge labels may overlap.
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      assert.ok(
        !boxesOverlap(labels[i], labels[j]),
        `${context}: right-edge label "${labels[i].text}" (y=${labels[i].y.toFixed(1)}) ` +
        `overlaps "${labels[j].text}" (y=${labels[j].y.toFixed(1)})`,
      );
    }
  }

  // No right-edge label may clip outside the SVG vertically.
  for (const t of labels) {
    assert.ok(t.top >= 0, `${context}: "${t.text}" top=${t.top.toFixed(1)} clips above the SVG`);
    assert.ok(t.bottom <= H, `${context}: "${t.text}" bottom=${t.bottom.toFixed(1)} clips below the SVG`);
  }

  // The right lane must stay clear of the x-axis day-label row.
  for (const t of labels) {
    assert.ok(
      t.bottom <= DAY_ROW_TOP,
      `${context}: "${t.text}" bottom=${t.bottom.toFixed(1)} reaches the day-label row (top=${DAY_ROW_TOP})`,
    );
  }
}

/* ============================================================
   Bug: on the Taper Planner chart the ACWR safe-zone labels
   ("0.8", "1.3"), the danger label ("1.5"), and the right-axis
   load ticks (e.g. "634") all share the right-edge x lane while
   their y positions come from two independent scales, so they
   render directly on top of each other.
   ============================================================ */

describe('Taper Planner chart: right-edge label collision', () => {
  test('repro: "1.3" safe-zone label and "634" load tick must not overlap', () => {
    // Max ACWR <= 2.0 forces acwrMax = 2.2, putting the "1.3" label at
    // y ~ 136.6. Max load 918.5 forces loadMax ~ 1056.3, putting the
    // middle load tick ("634") at y = 134.2. Same lane, 2.4px apart.
    const acwr = new Array(14).fill(1.1);
    const loads = new Array(14).fill(900);
    loads[5] = 918.5;
    const nodes = renderChart((c) => renderTaperChart(c, {
      projection: makeProjection(acwr, loads),
    }));
    const labels = rightLaneLabels(nodes);
    const l13 = labels.find((t) => t.text === '1.3');
    const l634 = labels.find((t) => t.text === '634');
    assert.ok(l13, 'expected a "1.3" safe-zone label on the right edge');
    assert.ok(l634, 'expected a "634" load tick on the right edge');
    assert.ok(
      !boxesOverlap(l13, l634),
      `"1.3" (y=${l13.y.toFixed(1)}) overlaps "634" (y=${l634.y.toFixed(1)})`,
    );
    assertRightLaneClean(nodes, 'repro state');
  });

  test('no right-edge label overlaps or clips across extreme slider states', () => {
    // Sweep the two independent scales across extreme states: low/high
    // ACWR ceilings crossed with low/high load ceilings. Each combo
    // moves the safe-zone / danger labels and the load ticks to
    // different y positions in the shared right lane.
    const maxAcwrValues = [0.5, 1.0, 1.3, 1.5, 1.8, 2.0, 2.5, 3.0, 4.0, 6.0, 10.0];
    const maxLoads = [0, 50, 200, 500, 918.5, 1500, 3000];
    for (const maxAcwr of maxAcwrValues) {
      for (const maxLoad of maxLoads) {
        const acwr = Array.from({ length: 14 }, (_, i) => (maxAcwr * (i + 1)) / 14);
        const loads = Array.from({ length: 14 }, (_, i) => (maxLoad * (i + 1)) / 14);
        const nodes = renderChart((c) => renderTaperChart(c, {
          projection: makeProjection(acwr, loads),
        }));
        assertRightLaneClean(nodes, `maxAcwr=${maxAcwr} maxLoad=${maxLoad}`);
      }
    }
  });

  test('right-edge labels keep their relative top-to-bottom order', () => {
    // Separation must never invert the visual stacking order of the
    // labels: a label that belongs lower on its own scale must not be
    // pushed above a label that belongs higher.
    const acwr = new Array(14).fill(1.1);
    const loads = new Array(14).fill(900);
    loads[5] = 918.5;
    const nodes = renderChart((c) => renderTaperChart(c, {
      projection: makeProjection(acwr, loads),
    }));
    const labels = rightLaneLabels(nodes).slice().sort((a, b) => a.y - b.y);
    // Load ticks are evenly spaced top (max) to bottom (0); the ACWR
    // zone labels sit between them by value. Check the load ticks alone:
    // their rounded values must decrease monotonically downward.
    const ticks = labels.filter((t) => /^-?\d+$/.test(t.text) && t.fs === 9);
    for (let i = 1; i < ticks.length; i++) {
      assert.ok(
        parseInt(ticks[i].text, 10) <= parseInt(ticks[i - 1].text, 10),
        `load tick order inverted: "${ticks[i - 1].text}" above "${ticks[i].text}"`,
      );
    }
  });

  test('RACE DAY marker label must not overlap any right-lane label', () => {
    // The RACE DAY label sits above the plot's top-right corner, centered
    // on the race-day line at the plot's right edge. Centered, its box
    // reaches into the right-label lane and collides with the top load
    // tick. It must stay clear of every right-lane label.
    const acwr = new Array(14).fill(1.1);
    const loads = new Array(14).fill(900);
    loads[5] = 918.5;
    const nodes = renderChart((c) => renderTaperChart(c, {
      projection: makeProjection(acwr, loads),
    }));
    const all = nodes.filter((n) => n.tag === 'text').map(textBox);
    const raceDay = all.find((t) => t.text === 'RACE DAY');
    assert.ok(raceDay, 'expected a RACE DAY marker label');
    for (const t of rightLaneLabels(nodes)) {
      assert.ok(
        !boxesOverlap(raceDay, t),
        `"RACE DAY" (x=${raceDay.x}, anchor=${raceDay.anchor}) overlaps right-lane label "${t.text}" (y=${t.y.toFixed(1)})`,
      );
    }
  });

  test('no two text elements on the chart overlap (all pairs)', () => {
    const acwr = new Array(14).fill(1.1);
    const loads = new Array(14).fill(900);
    loads[5] = 918.5;
    const nodes = renderChart((c) => renderTaperChart(c, {
      projection: makeProjection(acwr, loads),
    }));
    const all = nodes.filter((n) => n.tag === 'text').map(textBox);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        assert.ok(
          !boxesOverlap(all[i], all[j]),
          `"${all[i].text}" (x=${all[i].x.toFixed(1)}, y=${all[i].y.toFixed(1)}) overlaps ` +
          `"${all[j].text}" (x=${all[j].x.toFixed(1)}, y=${all[j].y.toFixed(1)})`,
        );
      }
    }
  });
});
