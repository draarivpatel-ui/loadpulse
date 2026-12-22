import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ewma, ewmaACWR, coupledACWR, uncoupledACWR, acwrZone, couplingBias,
  LAMBDA_ACUTE, LAMBDA_CHRONIC,
} from '../js/engine/ewma.js';

describe('EWMA constants', () => {
  test('LAMBDA_ACUTE equals 2/(7+1) = 0.25', () => {
    assert.equal(LAMBDA_ACUTE, 0.25);
  });

  test('LAMBDA_CHRONIC equals 2/(28+1)', () => {
    assert.ok(Math.abs(LAMBDA_CHRONIC - 2 / 29) < 1e-15);
  });

  test('LAMBDA_CHRONIC is approximately 0.06897', () => {
    assert.ok(Math.abs(LAMBDA_CHRONIC - 0.0689655) < 1e-5);
  });

  test('LAMBDA_ACUTE > LAMBDA_CHRONIC (acute responds faster)', () => {
    assert.ok(LAMBDA_ACUTE > LAMBDA_CHRONIC);
  });
});

describe('ewma()', () => {
  test('empty array returns empty array', () => {
    assert.deepEqual(ewma([], 0.25), []);
  });

  test('single element returns that element', () => {
    assert.deepEqual(ewma([500], 0.25), [500]);
  });

  test('first value seeds the series', () => {
    const result = ewma([100, 200, 300], 0.5);
    assert.equal(result[0], 100);
  });

  test('recurrence: EWMA(t) = lambda*load(t) + (1-lambda)*EWMA(t-1)', () => {
    const loads = [100, 200, 300];
    const lambda = 0.5;
    const result = ewma(loads, lambda);
    assert.equal(result[1], 0.5 * 200 + 0.5 * 100); // 150
    assert.equal(result[2], 0.5 * 300 + 0.5 * 150); // 225
  });

  test('lambda=1 returns the input unchanged', () => {
    const loads = [10, 20, 30, 40];
    assert.deepEqual(ewma(loads, 1), loads);
  });

  test('constant input converges to that constant', () => {
    const loads = new Array(100).fill(500);
    const result = ewma(loads, 0.25);
    assert.ok(Math.abs(result[99] - 500) < 1e-10);
  });

  test('zero input produces zero output', () => {
    const loads = new Array(10).fill(0);
    const result = ewma(loads, 0.25);
    assert.deepEqual(result, loads);
  });

  test('lambda must be in (0, 1]', () => {
    assert.throws(() => ewma([1, 2], 0), /lambda/);
    assert.throws(() => ewma([1, 2], -0.5), /lambda/);
    assert.throws(() => ewma([1, 2], 1.5), /lambda/);
  });

  test('non-array input returns empty array', () => {
    assert.deepEqual(ewma(null, 0.25), []);
    assert.deepEqual(ewma(undefined, 0.25), []);
    assert.deepEqual(ewma('string', 0.25), []);
  });

  test('step response: EWMA reaches ~63% of step after 1/lambda days', () => {
    // For lambda=0.25, time constant is ~4 days
    const loads = [...new Array(10).fill(0), ...new Array(20).fill(100)];
    const result = ewma(loads, 0.25);
    // After 4 days of 100: 100 * (1 - 0.75^4) = 100 * (1 - 0.3164) = 68.36
    const expected = 100 * (1 - Math.pow(0.75, 4));
    assert.ok(Math.abs(result[13] - expected) < 1e-10);
  });

  test('output length matches input length', () => {
    const loads = [1, 2, 3, 4, 5];
    assert.equal(ewma(loads, 0.25).length, loads.length);
  });

  test('large lambda tracks input more closely', () => {
    const loads = [0, 0, 0, 100, 0, 0, 0];
    const fast = ewma(loads, 0.9);
    const slow = ewma(loads, 0.1);
    assert.ok(fast[3] > slow[3]); // fast responds more to the spike
  });
});

describe('ewmaACWR()', () => {
  test('constant load produces ACWR of 1.0', () => {
    const loads = new Array(60).fill(500);
    const result = ewmaACWR(loads);
    // After convergence, acute === chronic === 500, so ACWR = 1.0
    assert.ok(Math.abs(result[59] - 1.0) < 1e-10);
  });

  test('ACWR rises when load increases', () => {
    const loads = [...new Array(30).fill(300), ...new Array(10).fill(900)];
    const result = ewmaACWR(loads);
    assert.ok(result[39] > 1.0);
  });

  test('ACWR falls when load decreases', () => {
    const loads = [...new Array(30).fill(900), ...new Array(10).fill(100)];
    const result = ewmaACWR(loads);
    assert.ok(result[39] < 1.0);
  });

  test('zero loads produce null ACWR (chronic = 0)', () => {
    const loads = new Array(30).fill(0);
    const result = ewmaACWR(loads);
    assert.equal(result[29], null);
  });

  test('output length matches input length', () => {
    const loads = new Array(50).fill(400);
    assert.equal(ewmaACWR(loads).length, 50);
  });

  test('EWMA ACWR responds faster than rolling to a spike', () => {
    const loads = [...new Array(40).fill(500)];
    loads.push(2000); // spike on day 41
    const ewmaResult = ewmaACWR(loads);
    // EWMA acute jumps immediately by 0.25 * 2000 = 500
    // EWMA chronic jumps by 0.069 * 2000 = 138
    // So EWMA ACWR should spike noticeably
    assert.ok(ewmaResult[40] > 1.3);
  });
});

describe('coupledACWR()', () => {
  test('returns null for first 27 entries (insufficient data)', () => {
    const loads = new Array(30).fill(500);
    const result = coupledACWR(loads);
    for (let i = 0; i < 27; i++) {
      assert.equal(result[i], null, `index ${i} should be null`);
    }
  });

  test('constant load produces ACWR of 1.0', () => {
    const loads = new Array(40).fill(500);
    const result = coupledACWR(loads);
    assert.ok(Math.abs(result[39] - 1.0) < 1e-10);
  });

  test('correctly computes coupled ratio at index 27', () => {
    // 28 days of data, all 100 except last 7 days are 200
    const loads = [...new Array(21).fill(100), ...new Array(7).fill(200)];
    const result = coupledACWR(loads);
    // acute = avg(last 7) = 200
    // chronic = avg(last 28) = (21*100 + 7*200) / 28 = (2100 + 1400) / 28 = 125
    // ACWR = 200 / 125 = 1.6
    assert.ok(Math.abs(result[27] - 1.6) < 1e-10);
  });

  test('zero chronic produces null', () => {
    const loads = new Array(30).fill(0);
    const result = coupledACWR(loads);
    assert.equal(result[29], null);
  });

  test('coupled ACWR is biased toward 1.0 during a spike', () => {
    // Build a scenario where uncoupled would show a higher ratio
    const loads = [...new Array(28).fill(200), ...new Array(7).fill(600)];
    const coupled = coupledACWR(loads);
    const uncoupled = uncoupledACWR(loads);
    // At the last index, coupled includes the spike in its denominator
    // so coupled < uncoupled
    const lastIdx = loads.length - 1;
    assert.ok(coupled[lastIdx] < uncoupled[lastIdx]);
  });
});

describe('uncoupledACWR()', () => {
  test('returns null for first 34 entries (insufficient data)', () => {
    const loads = new Array(40).fill(500);
    const result = uncoupledACWR(loads);
    for (let i = 0; i < 34; i++) {
      assert.equal(result[i], null, `index ${i} should be null`);
    }
  });

  test('constant load produces ACWR of 1.0', () => {
    const loads = new Array(50).fill(500);
    const result = uncoupledACWR(loads);
    assert.ok(Math.abs(result[49] - 1.0) < 1e-10);
  });

  test('correctly computes uncoupled ratio', () => {
    // 35 days: days 0-27 at 100 (chronic window), days 28-34 at 300 (acute window)
    const loads = [...new Array(28).fill(100), ...new Array(7).fill(300)];
    const result = uncoupledACWR(loads);
    // At index 34: acute = avg(days 28-34) = 300
    // chronic = avg(days 0-27) = 100
    // ACWR = 300 / 100 = 3.0
    assert.ok(Math.abs(result[34] - 3.0) < 1e-10);
  });

  test('uncoupled shows higher spike than coupled', () => {
    const loads = [...new Array(28).fill(300), ...new Array(7).fill(900)];
    const coupled = coupledACWR(loads);
    const uncoupled = uncoupledACWR(loads);
    const lastIdx = loads.length - 1;
    assert.ok(uncoupled[lastIdx] > coupled[lastIdx]);
  });

  test('zero chronic window produces null', () => {
    const loads = [...new Array(28).fill(0), ...new Array(7).fill(500)];
    const result = uncoupledACWR(loads);
    assert.equal(result[34], null);
  });
});

describe('acwrZone()', () => {
  test('null returns unknown', () => {
    assert.equal(acwrZone(null), 'unknown');
  });

  test('undefined returns unknown', () => {
    assert.equal(acwrZone(undefined), 'unknown');
  });

  test('NaN returns unknown', () => {
    assert.equal(acwrZone(NaN), 'unknown');
  });

  test('below 0.8 is low', () => {
    assert.equal(acwrZone(0.5), 'low');
    assert.equal(acwrZone(0.79), 'low');
    assert.equal(acwrZone(0), 'low');
  });

  test('0.8 to 1.3 inclusive is sweet', () => {
    assert.equal(acwrZone(0.8), 'sweet');
    assert.equal(acwrZone(1.0), 'sweet');
    assert.equal(acwrZone(1.3), 'sweet');
  });

  test('1.3 to 1.5 inclusive is caution', () => {
    assert.equal(acwrZone(1.31), 'caution');
    assert.equal(acwrZone(1.4), 'caution');
    assert.equal(acwrZone(1.5), 'caution');
  });

  test('above 1.5 is danger', () => {
    assert.equal(acwrZone(1.51), 'danger');
    assert.equal(acwrZone(2.0), 'danger');
    assert.equal(acwrZone(5.0), 'danger');
  });

  test('boundary at exactly 0.8', () => {
    assert.equal(acwrZone(0.8), 'sweet');
    assert.equal(acwrZone(0.7999), 'low');
  });

  test('boundary at exactly 1.3', () => {
    assert.equal(acwrZone(1.3), 'sweet');
    assert.equal(acwrZone(1.3001), 'caution');
  });

  test('boundary at exactly 1.5', () => {
    assert.equal(acwrZone(1.5), 'caution');
    assert.equal(acwrZone(1.5001), 'danger');
  });
});

describe('couplingBias()', () => {
  test('returns array same length as input', () => {
    const loads = new Array(50).fill(400);
    assert.equal(couplingBias(loads).length, 50);
  });

  test('null where either coupled or uncoupled is null', () => {
    const loads = new Array(30).fill(400);
    const bias = couplingBias(loads);
    // First 34 entries should be null (uncoupled needs 35 days)
    for (let i = 0; i < 30; i++) {
      assert.equal(bias[i], null);
    }
  });

  test('bias is negative during a load spike (coupled understates)', () => {
    const loads = [...new Array(35).fill(300), ...new Array(7).fill(900)];
    const bias = couplingBias(loads);
    const lastIdx = loads.length - 1;
    assert.ok(bias[lastIdx] < 0, 'coupled should be less than uncoupled during spike');
  });

  test('bias approaches 0 for constant load', () => {
    const loads = new Array(60).fill(500);
    const bias = couplingBias(loads);
    assert.ok(Math.abs(bias[59]) < 1e-10);
  });
});
