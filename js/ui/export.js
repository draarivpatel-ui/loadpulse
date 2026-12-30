/**
 * Export Module
 * CSV and JSON report generation and download.
 * Zero external dependencies.
 */

import { toCSV } from '../engine/csv.js';
import { computeSafeDailyLoadCeiling, describeGaps, TARGET_RISK } from '../engine/optimizer.js';
import { readinessPercentile } from '../engine/banister.js';
import { VERSION, VERSION_LABEL } from '../version.js';

/**
 * Trigger a file download in the browser.
 * @param {string} content
 * @param {string} filename
 * @param {string} mimeType
 */
export function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}

/**
 * Build a comprehensive analysis report object for a dataset.
 *
 * @param {object} dataset - {name, sport, dates, loads, injuries, acwrSeries}
 * @param {object} analysis - {ewma, coupled, uncoupled, banister, riskEval}
 * @param {boolean} [riskSupported=true] - v25 (P1-1): when false, no usable model
 *   fit exists, so modeled-risk fields are null (never invented percentages).
 * @returns {object}
 */
export function buildReport(dataset, analysis, pooledCoef = null, pooledMultiWeights = null, trainingFeatures = null, l2 = 0.01, riskSupported = true) {
  const { dates, loads, injuries } = dataset;
  const { ewma: ewmaArr, coupled, uncoupled, banister: ban, riskEval, multiRiskEval } = analysis;

  // P2-3: Use the consistent trailing 42-day percentile Readiness scale (0-100)
  const readyPct = readinessPercentile(ban.readiness);

  // v25 (P1-1): explicit outcome coverage (observed outcomes vs complaints).
  const observedOutcomes = injuries.reduce((n, v) => n + (v === 0 || v === 1 ? 1 : 0), 0);
  const reportedEvents = injuries.reduce((n, v) => n + (v === 1 ? 1 : 0), 0);

  // P1-4 (v29): distinguish in-sample (training) rows from held-out (test)
  // rows in the export. The temporal split boundary is floor(n * 0.6)
  // calendar days, matching calendarHeldOutSplit.
  const splitBoundary = Math.floor(dates.length * 0.6);
  const rows = dates.map((date, i) => ({
    date,
    load: loads[i],
    injury: injuries[i] === null || injuries[i] === undefined ? 'missing' : injuries[i],
    split: i < splitBoundary ? 'in-sample (train)' : 'held-out (test)',
    ewma_acwr: ewmaArr[i] !== null ? ewmaArr[i].toFixed(4) : '',
    coupled_acwr: coupled[i] !== null ? coupled[i].toFixed(4) : '',
    uncoupled_acwr: uncoupled[i] !== null ? uncoupled[i].toFixed(4) : '',
    fitness: ban.fitness[i].toFixed(2),
    fatigue: ban.fatigue[i].toFixed(2),
    readiness: readyPct[i].toFixed(1),
    readiness_raw: ban.readiness[i].toFixed(2),
    injury_risk: riskEval ? (riskEval.fullPredicted ? riskEval.fullPredicted[i].toFixed(4) : riskEval.predicted[i]?.toFixed(4) ?? '') : '',
    multi_feature_risk: multiRiskEval ? (multiRiskEval.fullPredicted ? multiRiskEval.fullPredicted[i].toFixed(4) : multiRiskEval.predicted[i]?.toFixed(4) ?? '') : '',
  }));

  // Compute Highest Load Within Limits for next 7 days (rule-based)
  const ceilingResult = computeSafeDailyLoadCeiling(loads, {
    days: 7,
    targetRisk: TARGET_RISK,
    modelType: 'multi',
    weights: pooledMultiWeights || [0, 0, 0, 0, 0],
    coef: pooledCoef || { b0: -2.5, b1: 0, b2: 3.0 },
    trainingFeatures,
    l2,
    ruleBasedOnly: true,
    modelGated: false,
    riskSupported,
  });

  return {
    meta: {
      tool: 'LoadPulse',
      version: VERSION,
      versionLabel: VERSION_LABEL,
      competition: 'AQX Sports Analytics Data Bowl 5.0',
      generated: new Date().toISOString(),
      athlete: dataset.name,
      sport: dataset.sport,
      position: dataset.position,
      days: dataset.days,
    },
    summary: {
      total_load: loads.reduce((a, b) => a + b, 0),
      avg_daily_load: loads.reduce((a, b) => a + b, 0) / loads.length,
      max_daily_load: Math.max(...loads),
      total_injuries: reportedEvents,
      observed_outcomes: observedOutcomes,
      model_supported: riskSupported,
      brier_score: riskEval ? riskEval.brier : null,
      brier_skill_score: riskEval ? riskEval.bss : null,
      ece: riskEval ? riskEval.ece : null,
      roc_auc: riskEval ? riskEval.auc : null,
      multi_feature_brier_score: multiRiskEval ? multiRiskEval.brier : null,
      multi_feature_brier_skill_score: multiRiskEval ? multiRiskEval.bss : null,
      multi_feature_ece: multiRiskEval ? multiRiskEval.ece : null,
      multi_feature_roc_auc: multiRiskEval ? multiRiskEval.auc : null,
    },
    highest_load_within_limits: {
      target_risk: ceilingResult.targetRisk,
      model_type: ceilingResult.modelType,
      rule_based_only: ceilingResult.ruleBasedOnly,
      model_gated: ceilingResult.modelGated,
      risk_supported: riskSupported,
      personal_cap_au: Number.isFinite(ceilingResult.personalCap) ? ceilingResult.personalCap : null,
      pre_spike_median_au: Number.isFinite(ceilingResult.preSpikeMedian) ? ceilingResult.preSpikeMedian : null,
      avg_ceiling_au: ceilingResult.avgCeiling,
      all_within_target: ceilingResult.allWithinTarget,
      note: ceilingResult.message,
      daily_ceilings: ceilingResult.ceilings.map((c) => ({
        day: c.day,
        ceiling_load_au: c.ceilingLoad,
        predicted_risk: c.predictedRisk,
        predicted_risk_upper_95ci: c.predictedRiskUpper95,
        // v33: true when the score's logit falls outside the training logit
        // range; the raw value is kept for audit but is a saturated
        // extrapolation artifact, not a meaningful probability.
        risk_extrapolated: !!c.riskExtrapolated,
        projected_acwr: c.projectedACWR,
        within_target: c.withinTarget,
        excluded_lower_loads: describeGaps(c),
      })),
    },
    daily: rows,
  };
}

/**
 * Export a report as CSV.
 * P2: Metadata header comments are OFF by default so exported CSVs
 * re-upload cleanly and open cleanly in R/Python/Excel.
 * Metadata is always included in the JSON export.
 *
 * @param {object} report - from buildReport()
 * @param {object} [opts]
 * @param {boolean} [opts.includeMetadata=false] - prepend # metadata header lines
 */
export function exportCSV(report, opts = {}) {
  const { includeMetadata = false } = opts;
  const csv = toCSV(report.daily);
  if (!includeMetadata) {
    downloadFile(csv, `loadpulse-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.csv`, 'text/csv');
    return;
  }
  const ceiling = report.highest_load_within_limits;
  const ceilingLines = ceiling && ceiling.daily_ceilings
    ? ceiling.daily_ceilings.map((c) =>
        `#   Day ${c.day}: ${c.within_target ? 'ceiling' : 'NO LOAD MEETS THE LIMITS, minimum tested'} ${Math.floor(c.ceiling_load_au)} AU | risk ${c.predicted_risk === null || c.predicted_risk === undefined ? 'N/A' : (c.predicted_risk * 100).toFixed(1) + '%'} (upper 95% CI ${c.predicted_risk_upper_95ci === null || c.predicted_risk_upper_95ci === undefined ? 'N/A' : (c.predicted_risk_upper_95ci * 100).toFixed(1) + '%'}) | ACWR ${c.projected_acwr?.toFixed(2) ?? 'N/A'}`
      ).join('\n') + '\n'
    : '';
  const header = `# LoadPulse ${report.meta.versionLabel} Report: ${report.meta.athlete} (${report.meta.sport})\n` +
    `# Generated: ${report.meta.generated}\n` +
    `# ACWR-Only Brier: ${report.summary.brier_score?.toFixed(4) ?? 'N/A'} | BSS: ${report.summary.brier_skill_score?.toFixed(4) ?? 'N/A'} | ECE: ${report.summary.ece?.toFixed(4) ?? 'N/A'} | AUC: ${report.summary.roc_auc?.toFixed(4) ?? 'N/A'}\n` +
    `# Multi-Feature Brier: ${report.summary.multi_feature_brier_score?.toFixed(4) ?? 'N/A'} | BSS: ${report.summary.multi_feature_brier_skill_score?.toFixed(4) ?? 'N/A'} | ECE: ${report.summary.multi_feature_ece?.toFixed(4) ?? 'N/A'} | AUC: ${report.summary.multi_feature_roc_auc?.toFixed(4) ?? 'N/A'}\n` +
    `# Highest Load Within Limits (target risk ${((ceiling?.target_risk ?? 0.2) * 100).toFixed(0)}%):\n` +
    (ceiling?.note ? `# ${ceiling.note}\n` : '') +
    ceilingLines;
  downloadFile(header + csv, `loadpulse-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.csv`, 'text/csv');
}

/**
 * Export a report as JSON. Metrics are exported as actual numbers.
 * @param {object} report - from buildReport()
 */
export function exportJSON(report) {
  downloadFile(
    JSON.stringify(report, null, 2),
    `loadpulse-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.json`,
    'application/json'
  );
}

/**
 * Export a clean one-page Markdown coach brief.
 * @param {object} report - from buildReport()
 * @param {object} verdict - from formatVerdict()
 */
export function exportCoachBrief(report, verdict) {
  const ceiling = report.highest_load_within_limits;
  // v25 (P1-1): explicit outcome coverage instead of "0 complaints" on 0 observations.
  const observed = report.summary.observed_outcomes ?? 0;
  const coverageLine = observed > 0
    ? `| Soreness/Complaint Days | ${report.summary.total_injuries} of ${observed} observed outcomes |`
    : '| Outcome Coverage | 0 observed outcomes (no outcome labels in this log) |';
  const riskNote = report.summary.model_supported === false
    ? '\nModeled risk: N/A (no usable outcome labels for model fitting; no risk percentages are shown).\n'
    : '';
  const lines = [
    `# LoadPulse Coach Brief: ${report.meta.athlete}`,
    '',
    `**Sport:** ${report.meta.sport} | **Position:** ${report.meta.position || 'N/A'}`,
    `**Generated:** ${report.meta.generated} | **LoadPulse ${report.meta.versionLabel}**`,
    '',
    '## Sideline Verdict',
    '',
    verdict ? `**${verdict.zoneLabel}**: ${verdict.action}` : 'No verdict available.',
    '',
    '## Key Metrics',
    '',
    `| Metric | Value |`,
    `|--------|-------|`,
    `| Total Load | ${report.summary.total_load.toLocaleString('en-US')} AU |`,
    `| Avg Daily Load | ${report.summary.avg_daily_load.toFixed(0)} AU |`,
    `| Max Daily Load | ${report.summary.max_daily_load.toLocaleString('en-US')} AU |`,
    coverageLine,
    `| ACWR-Only AUC | ${report.summary.roc_auc?.toFixed(4) ?? 'N/A'} |`,
    `| Multi-Feature AUC | ${report.summary.multi_feature_roc_auc?.toFixed(4) ?? 'N/A'} |`,
    '',
    '## Highest Load Within Limits (Next 7 Days)',
    '',
    `Personal cap: ${ceiling.personal_cap_au !== null ? Math.floor(ceiling.personal_cap_au).toLocaleString('en-US') + ' AU' : 'N/A'}`,
    `Rule-based only: ${ceiling.rule_based_only ? 'Yes' : 'No'} | Model gated: ${ceiling.model_gated ? 'Yes' : 'No (experimental)'}`,
    riskNote,
    `| Day | Ceiling (AU) | Projected ACWR | Within Target |`,
    `|-----|-------------|----------------|---------------|`,
    ...(ceiling.daily_ceilings || []).map((c) =>
      `| ${c.day} | ${Math.floor(c.ceiling_load_au).toLocaleString('en-US')} | ${c.projected_acwr?.toFixed(2) ?? 'N/A'} | ${c.within_target ? 'Yes' : 'No'} |`
    ),
    '',
    '---',
    'LoadPulse: honest about what the workload ratio can and cannot predict.',
    'Not medical advice. Consult a qualified sports scientist.',
  ];
  downloadFile(
    lines.join('\n'),
    `loadpulse-brief-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.md`,
    'text/markdown'
  );
}
