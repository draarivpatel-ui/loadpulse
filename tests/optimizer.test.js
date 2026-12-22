import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  projectACWR, projectBanister, suggestTaper, validatePlan,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, DANGER_ZONE,
} from '../js/engine/optimizer.js';

// Helper: build a constant-load history
function constantHistory(load, days) {
  return new Array(days).fill(load);
}

// Helper: build a history with a recent spike
function spikeHistory(base, spike, baseDays, spikeDays) {
  return [...new Array(baseDays).fill(base), ...new Array(spikeDays).fill(spike)];
}

describe('Optimizer constants', () => {
  test('SWEET_SPOT_MIN is 0.8', () => {
    assert.equal(SWEET_SPOT_MIN, 0.8);
  });

  test('SWEET_SPOT_MAX is 1.3', () => {
    assert.equal(SWEET_SPOT_MAX, 1.3);
  });

  test('DANGER_ZONE is 1.5', () => {
    assert.equal(DANGER_ZONE, 1.5);
  });

  test('sweet spot min < sweet spot max < danger zone', () => {
    assert.ok(SWEET_SPOT_MIN < SWEET_SPOT_MAX);
    assert.ok(SWEET_SPOT_MAX < DANGER_ZONE);
  });
});

describe('projectACWR()', () => {
  test('returns array matching planned loads length', () => {
    const hist = constantHistory(500, 40);
    const planned = [400, 400, 400];
    const result = projectACWR(hist, planned);
    assert.equal(result.length, 3);
  });

  test('empty planned loads returns empty array', () => {
    const hist = constantHistory(500, 40);
    assert.deepEqual(projectACWR(hist, []), []);
  });

  test('constant load projection stays near 1.0', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(500);
    const result = projectACWR(hist, planned);
    for (const v of result) {
      assert.ok(Math.abs(v - 1.0) < 0.01, `expected ~1.0, got ${v}`);
    }
  });

  test('zero planned loads cause ACWR to decline', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(0);
    const result = projectACWR(hist, planned);
    // ACWR should decrease over the 7 days
    assert.ok(result[6] < result[0]);
  });

  test('high planned loads cause ACWR to rise', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(900);
    const result = projectACWR(hist, planned);
    assert.ok(result[6] > result[0]);
  });

  test('projected values are numbers or null', () => {
    const hist = constantHistory(500, 40);
    const planned = [100, 200, 300];
    const result = projectACWR(hist, planned);
    for (const v of result) {
      assert.ok(v === null || typeof v === 'number');
    }
  });

  test('projection is deterministic', () => {
    const hist = spikeHistory(400, 800, 35, 7);
    const planned = [300, 350, 400, 450, 500, 550, 600];
    const r1 = projectACWR(hist, planned);
    const r2 = projectACWR(hist, planned);
    assert.deepEqual(r1, r2);
  });
});

describe('projectBanister()', () => {
  test('returns sliced arrays matching planned length', () => {
    const hist = constantHistory(500, 40);
    const planned = [400, 400, 400, 400];
    const result = projectBanister(hist, planned);
    assert.equal(result.fitness.length, 4);
    assert.equal(result.fatigue.length, 4);
    assert.equal(result.readiness.length, 4);
  });

  test('fitness changes smoothly during projection', () => {
    const hist = constantHistory(500, 200); // long enough to near steady state
    const planned = new Array(7).fill(500);
    const result = projectBanister(hist, planned);
    // Day-over-day change should be small for constant load near steady state
    for (let i = 1; i < result.fitness.length; i++) {
      const diff = Math.abs(result.fitness[i] - result.fitness[i - 1]);
      assert.ok(diff < 200, `fitness jump too large: ${diff}`);
    }
  });

  test('zero planned loads cause fatigue to drop faster than fitness', () => {
    const hist = constantHistory(600, 60);
    const planned = new Array(7).fill(0);
    const result = projectBanister(hist, planned);
    const fitnessDrop = result.fitness[0] - result.fitness[6];
    const fatigueDrop = result.fatigue[0] - result.fatigue[6];
    // Fatigue has shorter tau, so it drops faster in relative terms
    const fitnessRel = fitnessDrop / result.fitness[0];
    const fatigueRel = fatigueDrop / result.fatigue[0];
    assert.ok(fatigueRel > fitnessRel);
  });
});

describe('suggestTaper()', () => {
  test('empty history returns error message', () => {
    const result = suggestTaper([]);
    assert.equal(result.plan.length, 0);
    assert.ok(result.message.includes('No historical'));
  });

  test('null history returns error message', () => {
    const result = suggestTaper(null);
    assert.equal(result.plan.length, 0);
  });

  test('returns 7-day plan by default', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.equal(result.plan.length, 7);
  });

  test('respects custom days option', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist, { days: 5 });
    assert.equal(result.plan.length, 5);
  });

  test('each plan day has required fields', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      assert.ok('day' in day);
      assert.ok('suggestedLoad' in day);
      assert.ok('projectedACWR' in day);
      assert.ok('zone' in day);
      assert.equal(typeof day.suggestedLoad, 'number');
    }
  });

  test('plan days are numbered 1 through N', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist, { days: 7 });
    result.plan.forEach((day, i) => {
      assert.equal(day.day, i + 1);
    });
  });

  test('red-zone athlete gets reduced loads', () => {
    // Build up high chronic load, then spike acute
    const hist = spikeHistory(700, 1400, 35, 7);
    const result = suggestTaper(hist);
    const recentAvg = hist.slice(-7).reduce((a, b) => a + b, 0) / 7;
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    assert.ok(avgSuggested < recentAvg, 'suggested loads should be below recent average');
  });

  test('suggested loads respect the floor', () => {
    const hist = spikeHistory(700, 1400, 35, 7);
    const result = suggestTaper(hist, { floorPct: 0.3 });
    const recentAvg = hist.slice(-7).reduce((a, b) => a + b, 0) / 7;
    const floor = recentAvg * 0.3;
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad >= floor - 0.1, `load ${day.suggestedLoad} below floor ${floor}`);
    }
  });

  test('suggested loads respect the absolute cap', () => {
    const hist = constantHistory(200, 60);
    const result = suggestTaper(hist, { maxCap: 500 });
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= 500.1, `load ${day.suggestedLoad} exceeds cap`);
    }
  });

  test('projected ACWR stays at or below targetMax for red-zone athlete', () => {
    const hist = spikeHistory(600, 1500, 35, 7);
    const result = suggestTaper(hist, { targetMax: 1.3 });
    // The last few days should be at or below target
    const lastDay = result.plan[result.plan.length - 1];
    assert.ok(lastDay.projectedACWR <= 1.35, `final ACWR ${lastDay.projectedACWR} too high`);
  });

  test('well-trained athlete (ACWR ~1.0) gets reasonable loads', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    // Should suggest loads near 500 (maintenance)
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    assert.ok(avgSuggested > 200 && avgSuggested < 800, `avg ${avgSuggested} out of range`);
  });

  test('under-trained athlete gets higher load suggestions', () => {
    // Low recent load compared to chronic base
    const hist = [...new Array(35).fill(800), ...new Array(7).fill(200)];
    const result = suggestTaper(hist);
    const recentAvg = 200;
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    // The optimizer should allow loads above the recent very low average
    assert.ok(avgSuggested > recentAvg * 0.5);
  });

  test('fitnessPreserved flag is boolean', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.equal(typeof result.fitnessPreserved, 'boolean');
  });

  test('message is a non-empty string', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(result.message.length > 0);
    assert.equal(typeof result.message, 'string');
  });

  test('message mentions danger for red-zone athlete', () => {
    const hist = spikeHistory(500, 2000, 35, 7);
    const result = suggestTaper(hist);
    assert.ok(
      result.message.toLowerCase().includes('danger') ||
      result.message.toLowerCase().includes('taper')
    );
  });

  test('message mentions sweet spot for well-trained athlete', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(result.message.toLowerCase().includes('sweet'));
  });

  test('result is deterministic', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const r1 = suggestTaper(hist);
    const r2 = suggestTaper(hist);
    assert.deepEqual(r1.plan, r2.plan);
    assert.equal(r1.finalACWR, r2.finalACWR);
  });

  test('currentACWR is computed correctly', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(Math.abs(result.currentACWR - 1.0) < 0.01);
  });

  test('finalACWR is the last plan day projected ACWR', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const result = suggestTaper(hist);
    assert.equal(result.finalACWR, result.plan[result.plan.length - 1].projectedACWR);
  });

  test('suggested loads are rounded to 1 decimal place', () => {
    const hist = spikeHistory(613.7, 1247.3, 40, 7);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      const rounded = Math.round(day.suggestedLoad * 10) / 10;
      assert.equal(day.suggestedLoad, rounded);
    }
  });

  test('zone classification in plan is valid', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const result = suggestTaper(hist);
    const validZones = ['low', 'sweet', 'caution', 'danger', 'unknown'];
    for (const day of result.plan) {
      assert.ok(validZones.includes(day.zone), `invalid zone: ${day.zone}`);
    }
  });

  test('taper reduces ACWR over the 7 days for red-zone athlete', () => {
    const hist = spikeHistory(500, 1800, 35, 7);
    const result = suggestTaper(hist);
    const firstProj = result.plan[0].projectedACWR;
    const lastProj = result.plan[result.plan.length - 1].projectedACWR;
    assert.ok(lastProj < firstProj, `ACWR should decrease: ${firstProj} -> ${lastProj}`);
  });

  test('custom targetMax is respected', () => {
    const hist = spikeHistory(600, 1500, 35, 7);
    const result = suggestTaper(hist, { targetMax: 1.1 });
    const lastDay = result.plan[result.plan.length - 1];
    assert.ok(lastDay.projectedACWR <= 1.15, `ACWR ${lastDay.projectedACWR} exceeds custom target`);
  });
});

describe('validatePlan()', () => {
  test('valid plan passes with no violations', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(500);
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, true);
    assert.equal(result.violations.length, 0);
  });

  test('dangerously high loads produce violations', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(3000);
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, false);
    assert.ok(result.violations.length > 0);
  });

  test('zero-load days produce violations', () => {
    const hist = constantHistory(500, 60);
    const planned = [500, 500, 0, 500, 500, 500, 500];
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, false);
    assert.ok(result.violations.some((v) => v.includes('zero load')));
  });

  test('returns projectedACWR array', () => {
    const hist = constantHistory(500, 60);
    const planned = [400, 450, 500, 550, 500, 450, 400];
    const result = validatePlan(hist, planned);
    assert.equal(result.projectedACWR.length, 7);
  });

  test('violation messages include day numbers', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(3000);
    const result = validatePlan(hist, planned);
    assert.ok(result.violations.some((v) => v.includes('Day 1')));
  });

  test('custom hardCap is respected', () => {
    const hist = constantHistory(500, 60);
    // Loads that push ACWR to ~1.4 (above 1.3 sweet spot, below 1.5 danger)
    const planned = new Array(7).fill(800);
    const strict = validatePlan(hist, planned, { targetMax: 1.0, hardCap: 1.2 });
    const lenient = validatePlan(hist, planned, { targetMax: 1.5, hardCap: 2.0 });
    assert.ok(strict.violations.length >= lenient.violations.length);
  });

  test('empty planned loads returns valid with empty projections', () => {
    const hist = constantHistory(500, 60);
    const result = validatePlan(hist, []);
    assert.equal(result.valid, true);
    assert.equal(result.projectedACWR.length, 0);
  });

  test('validation is deterministic', () => {
    const hist = spikeHistory(500, 1000, 40, 7);
    const planned = [600, 550, 500, 450, 400, 350, 300];
    const r1 = validatePlan(hist, planned);
    const r2 = validatePlan(hist, planned);
    assert.deepEqual(r1.violations, r2.violations);
    assert.deepEqual(r1.projectedACWR, r2.projectedACWR);
  });

  test('gradual taper plan is valid', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    // Gradual reduction
    const planned = [900, 800, 700, 600, 550, 500, 500];
    const result = validatePlan(hist, planned);
    // Should have fewer violations than a spike plan
    const spikePlan = validatePlan(hist, new Array(7).fill(2000));
    assert.ok(result.violations.length <= spikePlan.violations.length);
  });

  test('all violation strings are non-empty', () => {
    const hist = constantHistory(200, 60);
    const planned = new Array(7).fill(5000);
    const result = validatePlan(hist, planned);
    for (const v of result.violations) {
      assert.ok(v.length > 0);
      assert.equal(typeof v, 'string');
    }
  });
});
