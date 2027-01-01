import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CACHE_NAME } from '../js/version.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');

const DISCLOSURE = 'AI coding tools wrote most of the code and tests.';

describe('v35 regression: visible AI disclosure footer (cache now at v36)', () => {
  test('index.html footer contains the exact AI disclosure sentence', () => {
    const footer = INDEX_HTML.match(/<footer class="site-footer">[\s\S]*?<\/footer>/);
    assert.ok(footer, 'site-footer element missing from index.html');
    assert.ok(footer[0].includes(DISCLOSURE),
      'footer must contain the exact sentence: ' + DISCLOSURE);
  });

  test('AI disclosure sentence has no em dash or en dash', () => {
    assert.ok(!DISCLOSURE.includes('\u2014'), 'disclosure must not contain em dash');
    assert.ok(!DISCLOSURE.includes('\u2013'), 'disclosure must not contain en dash');
  });

  test('sw.js CACHE_NAME is loadpulse-v37 (bumped from v35 in v36 hardening)', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v37'"),
      'sw.js must use loadpulse-v37');
    assert.ok(!SW_JS.includes("'loadpulse-v35'"),
      'sw.js must not reference the previous loadpulse-v35 cache');
  });

  test('version.js exports the loadpulse-v37 cache name', () => {
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v37'"),
      'version.js must export loadpulse-v37');
    assert.equal(CACHE_NAME, 'loadpulse-v37');
  });

  test('@media print still hides the site footer so the coach sheet stays 1 page', () => {
    const printBlock = STYLES_CSS.match(/@media print \{[\s\S]*$/);
    assert.ok(printBlock, '@media print block missing from styles.css');
    assert.ok(printBlock[0].includes('body > *:not(.print-sheet)'),
      'print CSS must hide every body child except .print-sheet, including .site-footer');
    // The footer is a direct child of body, so the rule above hides it in print.
    const bodyOpen = INDEX_HTML.indexOf('<body');
    const footerIdx = INDEX_HTML.indexOf('<footer class="site-footer">');
    const printSheetIdx = INDEX_HTML.indexOf('<section id="print-sheet"');
    assert.ok(bodyOpen !== -1 && footerIdx > bodyOpen && footerIdx < printSheetIdx,
      'site-footer must remain a top-level body child ahead of the print sheet');
  });
});
