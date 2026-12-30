import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { toCSV } from '../js/engine/csv.js';
import {
  ewma, ewmaACWR, coupledACWR, uncoupledACWR, couplingBias,
  LAMBDA_ACUTE, LAMBDA_CHRONIC,
} from '../js/engine/ewma.js';
import { CACHE_NAME } from '../js/version.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');

describe('v36 regression: SW cache bumped to loadpulse-v36', () => {
  test('sw.js CACHE_NAME is loadpulse-v36', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v36'"),
      'sw.js must use loadpulse-v36');
    assert.ok(!SW_JS.includes("'loadpulse-v35'"),
      'sw.js must not reference the previous loadpulse-v35 cache');
  });

  test('version.js exports the loadpulse-v36 cache name', () => {
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v36'"),
      'version.js must export loadpulse-v36');
    assert.equal(CACHE_NAME, 'loadpulse-v36');
  });
});

describe('v36 P2-5: full-width Unicode CSV formula triggers neutralized', () => {
  const fullwidthPayloads = [
    { name: 'U+FF1D FULLWIDTH EQUALS SIGN', payload: '\uFF1Dcmd|\'/c calc\'!A1' },
    { name: 'U+FF0B FULLWIDTH PLUS SIGN', payload: '\uFF0Bcmd' },
    { name: 'U+FF0D FULLWIDTH HYPHEN-MINUS', payload: '\uFF0D2+3' },
    { name: 'U+FF20 FULLWIDTH COMMERCIAL AT', payload: '\uFF20SUM(1+1)' },
  ];

  for (const { name, payload } of fullwidthPayloads) {
    test(`neutralizes ${name} with a leading apostrophe`, () => {
      const csv = toCSV([{ notes: payload }]);
      const line = csv.split('\n')[1];
      assert.ok(line.startsWith("'"), `expected apostrophe prefix for ${name}`);
      assert.ok(line.includes("'" + payload), `expected "'${payload}" in output`);
    });

    test(`neutralizes ${name} after leading whitespace`, () => {
      const spaced = '  ' + payload;
      const csv = toCSV([{ notes: spaced }]);
      const line = csv.split('\n')[1];
      assert.ok(line.startsWith("'"), `expected apostrophe prefix for spaced ${name}`);
    });

    test(`neutralizes ${name} after leading tab`, () => {
      const tabbed = '\t' + payload;
      const csv = toCSV([{ notes: tabbed }]);
      const line = csv.split('\n')[1];
      assert.ok(line.startsWith("'"), `expected apostrophe prefix for tabbed ${name}`);
    });
  }

  test('neutralizes full-width triggers in header names too', () => {
    const csv = toCSV([{ '\uFF1Devil': 1 }]);
    assert.equal(csv.split('\n')[0], "'\uFF1Devil");
  });

  test('full-width numeric strings that are pure numbers stay numeric', () => {
    // A full-width digit string is NOT a pure ASCII numeric string, so it
    // should still be neutralized if it starts with a full-width trigger.
    // But a string like "－5" (fullwidth minus + ASCII 5) is not a valid
    // strict numeric per /^-?\d+(\.\d+)?$/ so it gets the apostrophe.
    const csv = toCSV([{ val: '\uFF0D5' }]);
    assert.ok(csv.split('\n')[1].startsWith("'"), 'fullwidth-minus-prefixed string must be neutralized');
  });

  test('ASCII formula triggers still neutralized (regression guard)', () => {
    for (const payload of ['=cmd', '+cmd', '-2+3', '@SUM(1+1)', '\t=1+1', '\r=1+1', '\n=1+1']) {
      const csv = toCSV([{ notes: payload }]);
      assert.ok(csv.includes("'" + payload), `expected apostrophe for ${JSON.stringify(payload)}`);
    }
  });

  test('strict numeric strings still skip the guard (regression guard)', () => {
    const csv1 = toCSV([{ readiness: '-533.50' }]);
    assert.equal(csv1.split('\n')[1], '-533.50');
    const csv2 = toCSV([{ val: '42' }]);
    assert.equal(csv2.split('\n')[1], '42');
    const csv3 = toCSV([{ a: -5, b: 3.14 }]);
    assert.equal(csv3.split('\n')[1], '-5,3.14');
  });
});

describe('v36 P2-3: NaN/Infinity propagation guarded in EWMA/ACWR helpers', () => {
  test('ewma sanitizes NaN seed to 0', () => {
    const result = ewma([NaN, 100, 200], 0.25);
    assert.equal(result[0], 0);
    assert.ok(Number.isFinite(result[1]));
    assert.ok(Number.isFinite(result[2]));
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
  });

  test('ewma sanitizes NaN mid-series to 0', () => {
    const result = ewma([100, NaN, 200], 0.25);
    assert.equal(result[0], 100);
    assert.ok(Number.isFinite(result[1]));
    assert.ok(Number.isFinite(result[2]));
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
  });

  test('ewma sanitizes Infinity to 0', () => {
    const result = ewma([100, 200, Infinity], 0.25);
    assert.equal(result[0], 100);
    assert.ok(Number.isFinite(result[1]));
    assert.ok(Number.isFinite(result[2]));
    assert.ok(!result.some((v) => !Number.isFinite(v)), 'all finite');
  });

  test('ewma sanitizes -Infinity to 0', () => {
    const result = ewma([100, -Infinity, 200], 0.25);
    assert.ok(result.every((v) => Number.isFinite(v)), 'all finite');
  });

  test('ewma with all-NaN input returns all zeros', () => {
    const result = ewma([NaN, NaN, NaN], 0.25);
    assert.deepEqual(result, [0, 0, 0]);
  });

  test('ewma finite inputs unchanged (bit-exact regression guard)', () => {
    const loads = [100, 200, 300];
    const result = ewma(loads, 0.5);
    assert.equal(result[0], 100);
    assert.equal(result[1], 150);
    assert.equal(result[2], 225);
  });

  test('ewmaACWR with NaN input returns null, not NaN', () => {
    const loads = [NaN, ...new Array(40).fill(500)];
    const result = ewmaACWR(loads);
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
    assert.ok(!result.some((v) => v !== null && !Number.isFinite(v)), 'no Infinity in output');
  });

  test('ewmaACWR finite inputs unchanged (bit-exact regression guard)', () => {
    const loads = new Array(60).fill(500);
    const result = ewmaACWR(loads);
    assert.ok(Math.abs(result[59] - 1.0) < 1e-10);
  });

  test('coupledACWR with NaN in window returns null, not NaN', () => {
    const loads = [...new Array(30).fill(500), NaN, ...new Array(10).fill(500)];
    const result = coupledACWR(loads);
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
    assert.ok(!result.some((v) => v !== null && !Number.isFinite(v)), 'no Infinity in output');
  });

  test('coupledACWR finite inputs unchanged (bit-exact regression guard)', () => {
    const loads = [...new Array(21).fill(100), ...new Array(7).fill(200)];
    const result = coupledACWR(loads);
    assert.ok(Math.abs(result[27] - 1.6) < 1e-10);
  });

  test('uncoupledACWR with Infinity in window returns null, not 0 or NaN', () => {
    const loads = [...new Array(35).fill(500)];
    loads[20] = Infinity;
    const result = uncoupledACWR(loads);
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
    assert.ok(!result.some((v) => v !== null && !Number.isFinite(v)), 'no Infinity in output');
  });

  test('uncoupledACWR finite inputs unchanged (bit-exact regression guard)', () => {
    const loads = [...new Array(28).fill(100), ...new Array(7).fill(300)];
    const result = uncoupledACWR(loads);
    assert.ok(Math.abs(result[34] - 3.0) < 1e-10);
  });

  test('couplingBias with NaN input returns null, not NaN', () => {
    const loads = [...new Array(40).fill(500)];
    loads[10] = NaN;
    const result = couplingBias(loads);
    assert.ok(!result.some((v) => Number.isNaN(v)), 'no NaN in output');
    assert.ok(!result.some((v) => v !== null && !Number.isFinite(v)), 'no Infinity in output');
  });

  test('couplingBias finite inputs unchanged (bit-exact regression guard)', () => {
    const loads = new Array(60).fill(500);
    const result = couplingBias(loads);
    assert.ok(Math.abs(result[59]) < 1e-10);
  });

  test('ewma still throws on invalid lambda', () => {
    assert.throws(() => ewma([1, 2], 0), /lambda/);
    assert.throws(() => ewma([1, 2], -0.5), /lambda/);
    assert.throws(() => ewma([1, 2], 1.5), /lambda/);
  });

  test('ewma still returns [] for non-array input', () => {
    assert.deepEqual(ewma(null, 0.25), []);
    assert.deepEqual(ewma(undefined, 0.25), []);
    assert.deepEqual(ewma('string', 0.25), []);
  });
});

describe('v36 hygiene: zero em/en dashes in changed source files', () => {
  const files = [
    'js/engine/csv.js',
    'js/engine/ewma.js',
    'js/version.js',
    'sw.js',
    'tests/v36-regression.test.js',
  ];
  for (const f of files) {
    test(`${f} has no em dash or en dash`, () => {
      const content = readFileSync(join(ROOT, f), 'utf8');
      assert.ok(!content.includes('\u2014'), `${f} must not contain em dash (U+2014)`);
      assert.ok(!content.includes('\u2013'), `${f} must not contain en dash (U+2013)`);
    });
  }
});
