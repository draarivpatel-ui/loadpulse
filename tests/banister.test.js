import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  banister, impulseResponse, normalizeReadiness,
  TAU_FITNESS, TAU_FATIGUE, DEFAULT_K1, DEFAULT_K2, DEFAULT_BASE,
} from '../js/engine/banister.js';

describe('Banister constants', () => {
  test('TAU_FITNESS is 42', () => {
    assert.equal(TAU_FITNESS, 42);
  });

  test('TAU_FATIGUE is 7', () => {
    assert.equal(TAU_FATIGUE, 7);
  });

  test('DEFAULT_K1 is 1.0', () => {
    assert.equal(DEFAULT_K1, 1.0);
  });

  test('DEFAULT_K2 is 2.0', () => {
    assert.equal(DEFAULT_K2, 2.0);
  });

  test('DEFAULT_BASE is 50', () => {
    assert.equal(DEFAULT_BASE, 50);
  });

  test('fitness time constant > fatigue time constant', () => {
    assert.ok(TAU_FITNESS > TAU_FATIGUE);
  });
});

describe('banister()', () => {
  test('empty input returns empty arrays', () => {
    const result = banister([]);
    assert.deepEqual(result.fitness, []);
    assert.deepEqual(result.fatigue, []);
    assert.deepEqual(result.readiness, []);
  });

  test('null input returns empty arrays', () => {
    const result = banister(null);
    assert.deepEqual(result.fitness, []);
  });

  test('output lengths match input length', () => {
    const loads = new Array(30).fill(500);
    const result = banister(loads);
    assert.equal(result.fitness.length, 30);
    assert.equal(result.fatigue.length, 30);
    assert.equal(result.readiness.length, 30);
  });

  test('first day: fitness = k1 * load, fatigue = k2 * load', () => {
    const result = banister([100]);
    assert.equal(result.fitness[0], 100); // k1=1
    assert.equal(result.fatigue[0], 200); // k2=2
    assert.equal(result.readiness[0], 50 + 100 - 200); // -50
  });

  test('recurrence: fitness(t) = fitness(t-1)*exp(-1/tau1) + k1*load(t)', () => {
    const loads = [100, 200];
    const result = banister(loads);
    const decayF = Math.exp(-1 / 42);
    const expectedFit1 = 100 * decayF + 1 * 200;
    assert.ok(Math.abs(result.fitness[1] - expectedFit1) < 1e-10);
  });

  test('recurrence: fatigue(t) = fatigue(t-1)*exp(-1/tau2) + k2*load(t)', () => {
    const loads = [100, 200];
    const result = banister(loads);
    const decayG = Math.exp(-1 / 7);
    const expectedFat1 = 200 * decayG + 2 * 200;
    assert.ok(Math.abs(result.fatigue[1] - expectedFat1) < 1e-10);
  });

  test('readiness = base + fitness - fatigue at every step', () => {
    const loads = [300, 500, 200, 800, 100];
    const result = banister(loads);
    for (let i = 0; i < loads.length; i++) {
      const expected = 50 + result.fitness[i] - result.fatigue[i];
      assert.ok(Math.abs(result.readiness[i] - expected) < 1e-10);
    }
  });

  test('zero loads produce zero fitness and fatigue', () => {
    const loads = new Array(10).fill(0);
    const result = banister(loads);
    assert.deepEqual(result.fitness, new Array(10).fill(0));
    assert.deepEqual(result.fatigue, new Array(10).fill(0));
    assert.deepEqual(result.readiness, new Array(10).fill(50));
  });

  test('constant load: fitness converges to k1*load/(1-exp(-1/tau1))', () => {
    // Steady state: F_inf = k1 * load / (1 - exp(-1/tau1))
    const load = 100;
    const loads = new Array(500).fill(load);
    const result = banister(loads);
    const expectedSteady = load / (1 - Math.exp(-1 / 42));
    assert.ok(Math.abs(result.fitness[499] - expectedSteady) < expectedSteady * 0.001);
  });

  test('constant load: fatigue converges to k2*load/(1-exp(-1/tau2))', () => {
    const load = 100;
    const loads = new Array(500).fill(load);
    const result = banister(loads);
    const expectedSteady = 2 * load / (1 - Math.exp(-1 / 7));
    assert.ok(Math.abs(result.fatigue[499] - expectedSteady) < expectedSteady * 0.001);
  });

  test('fatigue decays faster than fitness after load stops', () => {
    const loads = [...new Array(30).fill(500), ...new Array(30).fill(0)];
    const result = banister(loads);
    // 10 days after stopping (index 39)
    const fitDecay = result.fitness[39] / result.fitness[29];
    const fatDecay = result.fatigue[39] / result.fatigue[29];
    assert.ok(fatDecay < fitDecay, 'fatigue should decay faster');
  });

  test('custom parameters are respected', () => {
    const result = banister([100, 100], { tau1: 10, tau2: 3, k1: 2, k2: 3, base: 100 });
    assert.equal(result.fitness[0], 200); // k1=2 * 100
    assert.equal(result.fatigue[0], 300); // k2=3 * 100
    assert.equal(result.readiness[0], 100 + 200 - 300); // 0
  });

  test('readiness rises during a taper (load reduction)', () => {
    // Build fitness, then taper
    const loads = [...new Array(42).fill(600), ...new Array(14).fill(150)];
    const result = banister(loads);
    const readinessBefore = result.readiness[41];
    const readinessAfter = result.readiness[55];
    assert.ok(readinessAfter > readinessBefore, 'readiness should improve during taper');
  });

  test('supercompensation: readiness peaks after fatigue clears', () => {
    const loads = [...new Array(30).fill(700), ...new Array(21).fill(0)];
    const result = banister(loads);
    // Readiness should peak somewhere in the rest period, not at the start
    const restReadiness = result.readiness.slice(30);
    const maxRestIdx = restReadiness.indexOf(Math.max(...restReadiness));
    assert.ok(maxRestIdx > 0, 'peak should not be on the first rest day');
  });
});

describe('impulseResponse()', () => {
  test('returns arrays of requested length', () => {
    const result = impulseResponse(50);
    assert.equal(result.fitness.length, 50);
    assert.equal(result.fatigue.length, 50);
  });

  test('fitness impulse decays with tau1=42', () => {
    const result = impulseResponse(100);
    // At t=42, fitness should be k1 * exp(-42/42) = k1 * exp(-1) ≈ 0.368
    const expected = Math.exp(-1);
    assert.ok(Math.abs(result.fitness[42] - expected) < 0.01);
  });

  test('fatigue impulse decays with tau2=7', () => {
    const result = impulseResponse(50);
    // At t=7, fatigue should be k2 * exp(-7/7) = 2 * exp(-1) ≈ 0.736
    const expected = 2 * Math.exp(-1);
    assert.ok(Math.abs(result.fatigue[7] - expected) < 0.01);
  });

  test('fatigue impulse is larger initially (k2 > k1)', () => {
    const result = impulseResponse(10);
    assert.ok(result.fatigue[0] > result.fitness[0]);
  });

  test('fatigue impulse decays below fitness impulse over time', () => {
    const result = impulseResponse(60);
    // After enough time, the faster-decaying fatigue drops below fitness
    assert.ok(result.fatigue[59] < result.fitness[59]);
  });

  test('both impulses approach zero as t increases', () => {
    const result = impulseResponse(500);
    assert.ok(result.fitness[499] < 0.01);
    assert.ok(result.fatigue[499] < 0.01);
  });
});

describe('normalizeReadiness()', () => {
  test('empty array returns empty array', () => {
    assert.deepEqual(normalizeReadiness([]), []);
  });

  test('constant array returns all 50s', () => {
    const result = normalizeReadiness([30, 30, 30]);
    assert.deepEqual(result, [50, 50, 50]);
  });

  test('min maps to 0, max maps to 100', () => {
    const result = normalizeReadiness([10, 20, 30, 40, 50]);
    assert.equal(result[0], 0);
    assert.equal(result[4], 100);
  });

  test('midpoint maps to 50', () => {
    const result = normalizeReadiness([0, 50, 100]);
    assert.equal(result[1], 50);
  });

  test('output is bounded in [0, 100]', () => {
    const input = [5, 15, 3, 99, 42, 77];
    const result = normalizeReadiness(input);
    for (const v of result) {
      assert.ok(v >= 0 && v <= 100);
    }
  });

  test('two-element array maps to [0, 100]', () => {
    const result = normalizeReadiness([100, 200]);
    assert.deepEqual(result, [0, 100]);
  });

  test('preserves ordering', () => {
    const input = [30, 10, 50, 20, 40];
    const result = normalizeReadiness(input);
    for (let i = 0; i < input.length; i++) {
      for (let j = 0; j < input.length; j++) {
        if (input[i] < input[j]) {
          assert.ok(result[i] < result[j]);
        }
      }
    }
  });
});
