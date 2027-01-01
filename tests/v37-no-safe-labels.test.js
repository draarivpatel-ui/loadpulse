import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CACHE_NAME } from '../js/version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('v37 regression: no visible "safe" UI labels', () => {
  test('index.html has no visible safe taper/ceiling/zone labels', () => {
    const html = read('index.html');
    const forbidden = [
      'Safe Taper',
      'Auto-Optimize to Safe Ceiling',
      'over the safe ceiling',
      'Safe daily ceiling',
      'Safe ceiling is the rule-based',
    ];
    for (const phrase of forbidden) {
      assert.equal(
        html.toLowerCase().includes(phrase.toLowerCase()),
        false,
        `index.html must not contain "${phrase}"`
      );
    }
  });

  test('js/ui/demo.js, composer-panel.js, print-sheet.js have no visible safe ceiling labels', () => {
    const demo = read('js/ui/demo.js');
    assert.equal(demo.includes('Auto-Optimize to Safe Ceiling'), false, 'demo.js must not mention Auto-Optimize to Safe Ceiling');

    const composerPanel = read('js/ui/composer-panel.js');
    assert.equal(composerPanel.toLowerCase().includes('over the safe ceiling'), false, 'composer-panel.js must not say over the safe ceiling');
    assert.equal(composerPanel.toLowerCase().includes('inside the safe ceiling'), false, 'composer-panel.js must not say inside the safe ceiling');

    const printSheet = read('js/ui/print-sheet.js');
    assert.equal(printSheet.toLowerCase().includes('the safe daily load ceiling'), false, 'print-sheet.js must not say The safe daily load ceiling');

    const mainJs = read('js/main.js');
    assert.equal(mainJs.toLowerCase().includes('safe ceiling'), false, 'js/main.js must not render Safe Ceiling labels');
  });

  test('js/charts/taper-chart.js and composer-chart.js have no visible safe zone/ceiling labels', () => {
    const taperChart = read('js/charts/taper-chart.js');
    assert.equal(taperChart.includes('Safe zone 0.8-1.3'), false, 'taper-chart.js must not say Safe zone 0.8-1.3');

    const composerChart = read('js/charts/composer-chart.js');
    assert.equal(composerChart.toLowerCase().includes('over the safe ceiling'), false, 'composer-chart.js must not say over the safe ceiling');

    const docForbidden = [
      'Safe Taper',
      'Auto-Optimize to Safe Ceiling',
      'safe daily load ceiling',
      'safe load ceiling',
      'safe ceiling',
      'safe daily ceiling',
      'safe zone',
    ];
    for (const doc of ['README.md', 'DEVPOST_SUBMISSION_PACK.md']) {
      const text = read(doc);
      for (const phrase of docForbidden) {
        assert.equal(
          text.toLowerCase().includes(phrase.toLowerCase()),
          false,
          `${doc} must not contain "${phrase}"`
        );
      }
    }
  });

  test('sw.js and js/version.js use loadpulse-v37', () => {
    const sw = read('sw.js');
    const ver = read('js/version.js');
    assert.ok(sw.includes("const CACHE_NAME = 'loadpulse-v37'"), 'sw.js must use loadpulse-v37');
    assert.ok(ver.includes("CACHE_NAME = 'loadpulse-v37'"), 'version.js must export loadpulse-v37');
    assert.equal(CACHE_NAME, 'loadpulse-v37');
  });
});
