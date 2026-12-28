import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPrintSheetModel } from '../js/ui/print-sheet.js';
import { wilsonCI } from '../js/data/wilson.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import { ewmaACWR, acwrZone } from '../js/engine/ewma.js';
import { banister, readinessPercentile } from '../js/engine/banister.js';
import { computeSafeDailyLoadCeiling, formatCeiling, TARGET_RISK } from '../js/engine/optimizer.js';
import { ZONE_LABELS } from '../js/engine/triage.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');

// Live values for the first preset athlete, mirroring js/main.js handlePrintSheet.
const ds = getAllDatasets()[0];
const loads = ds.loads;
const lastIdx = loads.length - 1;
const ewma = ewmaACWR(loads);
const ban = banister(loads);
const readyPct = readinessPercentile(ban.readiness);
const ceilingResult = computeSafeDailyLoadCeiling(loads, {
  days: 7,
  targetRisk: TARGET_RISK,
  modelType: 'multi',
  weights: [0, 0, 0, 0, 0],
  trainingFeatures: null,
  l2: 0.01,
  ruleBasedOnly: true,
  modelGated: false,
});
const day1 = ceilingResult.ceilings[0] || null;

function liveInput() {
  return {
    athleteName: ds.name,
    sport: ds.sport,
    asOf: ds.dates[lastIdx],
    versionLabel: 'v18',
    acwr: ewma[lastIdx],
    acwrZoneLabel: ZONE_LABELS[acwrZone(ewma[lastIdx])],
    fitness: ban.fitness[lastIdx],
    fatigue: ban.fatigue[lastIdx],
    readinessPct: readyPct[lastIdx],
    ceiling: {
      day1Load: day1 ? day1.ceilingLoad : null,
      withinTarget: day1 ? day1.withinTarget === true : false,
      personalCap: ceilingResult.personalCap,
      message: ceilingResult.message,
    },
    runners: REAL_RUNNERS_SUMMARY,
  };
}

describe('print-sheet: model structure and live values', () => {
  const model = buildPrintSheetModel(liveInput());

  test('title and athlete lines are present', () => {
    assert.equal(model.title, 'LoadPulse Sideline Planning Sheet');
    assert.ok(model.athleteLine.includes(ds.name));
    assert.ok(model.athleteLine.includes(ds.sport));
    assert.ok(model.asOfLine.includes(ds.dates[lastIdx]));
    assert.ok(model.versionLine.includes('v18'));
  });

  test('readiness rows carry the live EWMA ACWR and Banister values', () => {
    const rows = Object.fromEntries(model.readiness.rows);
    assert.ok(rows['EWMA ACWR'].startsWith(ewma[lastIdx].toFixed(2)));
    assert.ok(rows['EWMA ACWR'].includes(ZONE_LABELS[acwrZone(ewma[lastIdx])]));
    assert.equal(rows['Banister Fitness (tau = 42d)'], ban.fitness[lastIdx].toFixed(1));
    assert.equal(rows['Banister Fatigue (tau = 7d)'], ban.fatigue[lastIdx].toFixed(1));
    assert.equal(rows['Readiness (42-day percentile)'], readyPct[lastIdx].toFixed(0));
  });

  test('ceiling rows show the live Day-1 ceiling and personal cap', () => {
    const rows = Object.fromEntries(model.ceiling.rows);
    if (day1 && day1.withinTarget) {
      assert.equal(rows['Tomorrow: highest load within limits'], `${formatCeiling(day1.ceilingLoad)} AU`);
    } else {
      assert.equal(rows['Tomorrow: highest load within limits'], 'None within limits');
    }
    if (Number.isFinite(ceilingResult.personalCap)) {
      assert.equal(rows['Personal cap'], `${formatCeiling(ceilingResult.personalCap)} AU`);
    }
  });

  test('all 4 Lovdal 2021 ACWR bands appear with exact Wilson 95% CIs', () => {
    assert.equal(model.runners.bands.length, REAL_RUNNERS_SUMMARY.acwrBands.length);
    for (let i = 0; i < model.runners.bands.length; i++) {
      const band = REAL_RUNNERS_SUMMARY.acwrBands[i];
      const row = model.runners.bands[i];
      const ci = wilsonCI(band.injuries, band.count);
      assert.equal(row.label, band.label);
      assert.equal(row.eventDays, band.count);
      assert.equal(row.injuries, band.injuries);
      assert.equal(row.ratePct, `${(band.rate * 100).toFixed(2)}%`);
      assert.equal(row.ciPct, `[${(ci.low * 100).toFixed(2)}%, ${(ci.high * 100).toFixed(2)}%]`);
    }
  });

  test('runners heading cites 74 runners and Lovdal 2021 CC0', () => {
    assert.ok(model.runners.heading.includes('74'));
    assert.ok(model.runners.heading.includes('Lovdal'));
    assert.ok(model.runners.heading.includes('2021'));
    assert.ok(model.runners.heading.includes('CC0'));
    assert.ok(model.runners.summaryLine.includes(REAL_RUNNERS_SUMMARY.totalRows.toLocaleString('en-US')));
    assert.ok(model.runners.summaryLine.includes(String(REAL_RUNNERS_SUMMARY.totalInjuries)));
  });
});

describe('print-sheet: honest disclosures and disclaimer', () => {
  const model = buildPrintSheetModel(liveInput());
  const allText = [
    ...model.disclosures,
    model.disclaimer,
    model.ceiling.message,
  ].join('\n');

  test('rule-based ceiling disclosure is explicit', () => {
    assert.ok(allText.includes('rule-based'), 'must disclose the ceiling is rule-based');
    assert.ok(allText.includes('not model-based') || allText.includes('not used to set the cap'),
      'must disclose modeled risk is not used for the cap');
  });

  test('personal-cap disclosure is explicit and honest', () => {
    assert.ok(allText.includes('Personal cap'), 'must mention the personal cap');
    assert.ok(allText.includes('experimental'), 'must label modeled risk experimental');
  });

  test('non-medical educational disclaimer is present', () => {
    assert.ok(model.disclaimer.includes('Not medical advice'));
    assert.ok(model.disclaimer.includes('Educational'));
    assert.ok(model.disclaimer.includes('Consult a qualified sports scientist or physician'));
  });

  test('empirical context disclosure mentions overlapping Wilson CIs and cluster bootstrap', () => {
    assert.ok(allText.includes('Wilson'));
    assert.ok(allText.includes('cluster'));
    assert.ok(allText.includes('74 real competitive runners'));
  });

  test('missing ceiling data degrades to honest N/A, never a fabricated number', () => {
    const sparse = buildPrintSheetModel({
      athleteName: 'Test Athlete',
      sport: 'Test',
      asOf: null,
      versionLabel: 'v18',
      acwr: null,
      acwrZoneLabel: 'No reading',
      fitness: null,
      fatigue: null,
      readinessPct: null,
      ceiling: { day1Load: null, withinTarget: false, personalCap: Infinity, message: '' },
      runners: REAL_RUNNERS_SUMMARY,
    });
    const rows = Object.fromEntries(sparse.ceiling.rows);
    assert.equal(rows['Tomorrow: highest load within limits'], 'None within limits');
    assert.equal(rows['Personal cap'], 'N/A');
    assert.ok(sparse.disclosures.some((d) => d.includes('not enough logged history')));
    const readiness = Object.fromEntries(sparse.readiness.rows);
    assert.equal(readiness['EWMA ACWR'], 'N/A (No reading)');
  });
});

describe('print-sheet: wiring and safety statics', () => {
  test('index.html has a print-sheet section with no h1', () => {
    const m = INDEX_HTML.match(/<section id="print-sheet"[\s\S]*?<\/section>/);
    assert.ok(m, 'print-sheet section missing from index.html');
    assert.ok(!m[0].includes('<h1'), 'print sheet must not add a second h1');
  });

  test('index.html has the share and print buttons', () => {
    assert.ok(INDEX_HTML.includes('id="share-link-btn"'));
    assert.ok(INDEX_HTML.includes('id="print-sheet-btn"'));
    assert.ok(INDEX_HTML.includes('id="share-status"'));
  });

  test('main.js imports the share/print modules and renders with textContent', () => {
    assert.ok(MAIN_JS.includes("from './ui/share-link.js'"));
    assert.ok(MAIN_JS.includes("from './ui/print-sheet.js'"));
    const start = MAIN_JS.indexOf('function renderPrintSheet');
    const end = MAIN_JS.indexOf('function handlePrintSheet');
    assert.ok(start > 0 && end > start, 'renderPrintSheet/handlePrintSheet missing');
    const body = MAIN_JS.slice(start, end);
    assert.ok(!body.includes('innerHTML'), 'renderPrintSheet must not use innerHTML');
    assert.ok(body.includes('textContent'), 'renderPrintSheet must use textContent');
  });

  test('styles.css hides the sheet on screen and shows it only in print', () => {
    assert.ok(STYLES_CSS.includes('.print-sheet { display: none; }'));
    const printBlock = STYLES_CSS.match(/@media print \{[\s\S]*$/);
    assert.ok(printBlock, '@media print block missing');
    assert.ok(printBlock[0].includes('.print-sheet { display: block !important; }'));
    assert.ok(printBlock[0].includes('body > *:not(.print-sheet)'));
  });

  test('share/print files contain no em dash or en dash', () => {
    for (const f of ['js/ui/share-link.js', 'js/ui/print-sheet.js', 'tests/share-link.test.js', 'tests/print-sheet.test.js']) {
      const content = readFileSync(join(ROOT, f), 'utf8');
      assert.ok(!content.includes('\u2014'), `${f} must not contain em dash`);
      assert.ok(!content.includes('\u2013'), `${f} must not contain en dash`);
    }
  });

  test('share/print modules use no unseeded Math.random', () => {
    for (const f of ['js/ui/share-link.js', 'js/ui/print-sheet.js']) {
      const content = readFileSync(join(ROOT, f), 'utf8');
      assert.ok(!content.includes('Math.random'), `${f} must not use Math.random`);
    }
  });
});
