/**
 * Plan Session
 *
 * Holds the 7-day plan shown in the Taper Planner and remembers whether the
 * coach actually edited it. Rendering the planner only seeds a baseline plan;
 * it never counts as an edit, so opening a flagged athlete from the triage
 * board or the guided tour always lands on an optimized taper unless the coach
 * has hand-edited that same athlete's plan.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { buildPreset } from '../load-composer.js';
import { suggestTaper } from './optimizer.js';

export const PLAN_DAYS = 7;

export class PlanSession {
  constructor() {
    this.clear();
  }

  /** Forget the plan, e.g. after a new log is uploaded. */
  clear() {
    this.athleteId = null;
    this.loads = [];
    this.coachEdited = false;
    this.suggestion = null;
  }

  /** Drop the plan, and any edits, when a different athlete becomes active. */
  selectAthlete(athleteId) {
    if (this.athleteId !== athleteId) this.clear();
  }

  /** Seed the repeat-last-week baseline if this athlete has no plan yet. */
  ensure(athleteId, history) {
    if (this.athleteId === athleteId && this.loads.length === PLAN_DAYS) return;
    this.clear();
    this.athleteId = athleteId;
    this.loads = buildPreset('current', history);
  }

  /** Commit a complete week from the composer or a validated share link. */
  replaceWeek(athleteId, loads) {
    if (!Array.isArray(loads) || loads.length !== PLAN_DAYS
      || !Array.from(loads).every((n) => Number.isFinite(n) && n >= 0)) {
      throw new RangeError('Expected seven non-negative daily loads');
    }
    this.athleteId = athleteId;
    this.loads = loads.slice();
    this.coachEdited = true;
    this.suggestion = null;
  }

  /** Share the committed loads, never a chart animation or another athlete's week. */
  snapshot(athleteId) {
    if (this.athleteId !== athleteId || this.loads.length !== PLAN_DAYS) return null;
    return { l: this.loads.slice(), t: this.suggestion ? 1 : 0 };
  }

  /** Replace the plan with the recent daily average. */
  reset(athleteId, history) {
    const recent = history.slice(-PLAN_DAYS);
    const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    this.athleteId = athleteId;
    this.loads = Array(PLAN_DAYS).fill(Math.round(avg));
    this.coachEdited = false;
    this.suggestion = null;
  }

  /** Record a manual change to one day. */
  edit(day, load) {
    this.loads[day] = Number.isFinite(load) && load > 0 ? load : 0;
    this.coachEdited = true;
    this.suggestion = null;
  }

  /** Replace the plan with an optimized taper that respects the daily ceilings. */
  optimize(athleteId, history, limits = null) {
    const result = suggestTaper(history, { days: PLAN_DAYS, limits });
    this.athleteId = athleteId;
    this.loads = result.plan.map((p) => p.suggestedLoad);
    this.coachEdited = false;
    this.suggestion = result;
    return result;
  }

  /** True when this athlete's plan holds manual edits worth keeping. */
  hasEdits(athleteId) {
    return this.coachEdited && this.athleteId === athleteId;
  }
}
