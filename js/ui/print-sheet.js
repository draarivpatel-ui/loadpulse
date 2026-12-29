/**
 * Ink-Friendly Coach Sideline Planning Sheet (v17+)
 *
 * Builds a pure view model for the 1-page `@media print` sheet: the
 * athlete's EWMA ACWR, Banister fitness-fatigue readiness, the rule-based
 * safe daily load ceiling with its explicit personal-cap disclosure, the
 * 74-runner Lovdal 2021 empirical injury-rate context with exact Wilson
 * 95% CIs and athlete-clustered bootstrap 95% CIs (v27), and a non-medical
 * educational disclaimer.
 *
 * The model is plain data. The DOM rendering in main.js uses textContent
 * only, so no hash or user string ever reaches an HTML sink.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { wilsonCI } from '../data/wilson.js';
import { formatCeiling } from '../engine/optimizer.js';

function fmtNum(v, decimals = 2) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return v.toFixed(decimals);
}

function fmtPct2(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return `${(v * 100).toFixed(2)}%`;
}

/**
 * Build the print-sheet view model.
 *
 * @param {object} input
 * @param {string} input.athleteName
 * @param {string} input.sport
 * @param {string|null} input.asOf - last logged date (YYYY-MM-DD)
 * @param {string} input.versionLabel - e.g. 'v18'
 * @param {number|null} input.acwr - current EWMA ACWR
 * @param {string} input.acwrZoneLabel - e.g. 'Caution'
 * @param {number|null} input.fitness - Banister fitness (tau = 42d)
 * @param {number|null} input.fatigue - Banister fatigue (tau = 7d)
 * @param {number|null} input.readinessPct - trailing 42-day percentile (0-100)
 * @param {object} input.ceiling - {day1Load, withinTarget, personalCap, message}
 * @param {object} input.runners - REAL_RUNNERS_SUMMARY-shaped object
 * @param {object} [input.rtp] - optional RTP summary {layoffDays, rows: [[label, value], ...]}
 * @param {boolean} [input.isCustomUpload] - true when viewing an uploaded CSV
 * @returns {object} plain-data view model for the print sheet
 */
export function buildPrintSheetModel(input) {
  const runners = input && input.runners ? input.runners : {};
  const ceiling = input && input.ceiling ? input.ceiling : {};
  const bands = Array.isArray(runners.acwrBands) ? runners.acwrBands : [];

  const bandRows = bands.map((b) => {
    const ci = wilsonCI(b.injuries, b.count);
    return {
      label: String(b.label),
      eventDays: b.count,
      injuries: b.injuries,
      ratePct: fmtPct2(b.rate),
      ciPct: `[${fmtPct2(ci.low)}, ${fmtPct2(ci.high)}]`,
      clusterCiPct: (typeof b.clusterCi95Low === 'number' && typeof b.clusterCi95High === 'number')
        ? `[${fmtPct2(b.clusterCi95Low)}, ${fmtPct2(b.clusterCi95High)}]`
        : 'N/A',
    };
  });

  const capFinite = Number.isFinite(ceiling.personalCap);
  const day1Finite = Number.isFinite(ceiling.day1Load);
  const day1Within = ceiling.withinTarget === true && day1Finite;

  const disclosures = [
    // v25 (P1-3): state the exact bounds the ceiling actually enforces. The
    // 0.8 lower band edge and the 35% day-over-day ramp are Auto-Suggest
    // targets, not hard ceiling rules.
    'The safe daily load ceiling is rule-based, not model-based: it enforces the upper ACWR bound (projected ACWR <= 1.30), the athlete-specific personal cap, and the pre-spike median after a spike. The 0.8 lower band edge and the 35% day-over-day ramp are Auto-Suggest targets, not hard ceiling rules.',
    capFinite
      ? `Personal cap: ${formatCeiling(ceiling.personalCap)} AU, derived from this athlete's own logged history (rule-based).`
      : 'Personal cap: not enough logged history yet (rule-based).',
    'Modeled injury risk is experimental and is not used to set the cap.',
    // v25 (P1-4): Wilson intervals treat overlapping event-days as
    // independent; they are descriptive context, not proof of equivalence.
    // v27: cluster bootstrap intervals account for within-athlete correlation.
    // P1-5 (v29): distinguish the 74-runner source from the 73-runner band
    // denominator (one runner is excluded for a zero prior-week mean), and
    // distinguish the weekly-distance-ratio exposure from the EWMA ACWR
    // exposure used everywhere else in the app.
    'Empirical context: the source dataset has 74 real competitive runners (Lovdal et al. 2021, CC0); the ACWR-band rates below use the 73 runners with a non-zero prior-two-week mean (39,374 event-days). The band exposure is an uncoupled weekly distance ratio (last week km / mean of prior 2 weeks km), not the EWMA ACWR shown above, so bands are matched by numeric cutoff only. Two 95% CI types are shown: Wilson intervals treat overlapping event-days as independent; athlete-clustered bootstrap intervals resample whole athletes and are wider due to within-athlete correlation. Both are descriptive context, not proof that the bands are equivalent.',
  ];

  return {
    title: 'LoadPulse Sideline Planning Sheet',
    athleteLine: `${input.athleteName} (${input.sport})`,
    asOfLine: input.asOf ? `Log through ${input.asOf}` : 'No logged dates',
    versionLine: `Generated by LoadPulse ${input.versionLabel}`,
    readiness: {
      heading: 'Readiness',
      rows: [
        ['EWMA ACWR', `${fmtNum(input.acwr)} (${input.acwrZoneLabel})`],
        ['Banister Fitness (tau = 42d)', fmtNum(input.fitness, 1)],
        ['Banister Fatigue (tau = 7d)', fmtNum(input.fatigue, 1)],
        ['Readiness (42-day percentile)', fmtNum(input.readinessPct, 0)],
      ],
    },
    ceiling: {
      heading: 'Highest Load Within Limits (Rule-Based)',
      rows: [
        ['Tomorrow: highest load within limits', day1Within ? `${formatCeiling(ceiling.day1Load)} AU` : 'None within limits'],
        ['Personal cap', capFinite ? `${formatCeiling(ceiling.personalCap)} AU` : 'N/A'],
      ],
      message: typeof ceiling.message === 'string' ? ceiling.message : '',
    },
    runners: {
      heading: `Empirical Context: 73 of 74 Competitive Runners, band denominator (Lovdal et al. 2021, CC0)`,
      // v25 (P1-4): each row is an event day.
      summaryLine: `${(runners.totalRows ?? 0).toLocaleString('en-US')} source event-days, ${runners.totalInjuries ?? 0} injuries; band rates use the ratio-eligible subset`,
      bands: bandRows,
    },
    rtp: input.rtp && Array.isArray(input.rtp.rows) && input.rtp.rows.length > 0
      ? {
          heading: `Return-to-Play Ramp (28 days after a ${input.rtp.layoffDays}-day layoff)`,
          rows: input.rtp.rows.map(([label, value]) => [String(label), String(value)]),
          note: 'Rule-based planning aid, not clinical clearance.',
        }
      : null,
    disclosures,
    disclaimer: input.isCustomUpload
      ? 'Educational planning aid only. Not medical advice. Consult a qualified sports scientist or physician before making real athlete decisions.'
      : 'Educational planning aid only. Not medical advice. Demonstration data. Consult a qualified sports scientist or physician before making real athlete decisions.',
  };
}
