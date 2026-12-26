/**
 * Export Module
 * CSV and JSON report generation and download.
 * Zero external dependencies.
 */

import { toCSV } from '../engine/csv.js';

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
 * @returns {object}
 */
export function buildReport(dataset, analysis) {
  const { dates, loads, injuries } = dataset;
  const { ewma: ewmaArr, coupled, uncoupled, banister: ban, riskEval, multiRiskEval } = analysis;

  const rows = dates.map((date, i) => ({
    date,
    load: loads[i],
    injury: injuries[i],
    ewma_acwr: ewmaArr[i] !== null ? ewmaArr[i].toFixed(4) : '',
    coupled_acwr: coupled[i] !== null ? coupled[i].toFixed(4) : '',
    uncoupled_acwr: uncoupled[i] !== null ? uncoupled[i].toFixed(4) : '',
    fitness: ban.fitness[i].toFixed(2),
    fatigue: ban.fatigue[i].toFixed(2),
    readiness: ban.readiness[i].toFixed(2),
    injury_risk: riskEval ? (riskEval.fullPredicted ? riskEval.fullPredicted[i].toFixed(4) : riskEval.predicted[i]?.toFixed(4) ?? '') : '',
    multi_feature_risk: multiRiskEval ? (multiRiskEval.fullPredicted ? multiRiskEval.fullPredicted[i].toFixed(4) : multiRiskEval.predicted[i]?.toFixed(4) ?? '') : '',
  }));

  return {
    meta: {
      tool: 'LoadPulse',
      version: '1.0.0',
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
      total_injuries: injuries.reduce((a, b) => a + b, 0),
      brier_score: riskEval ? riskEval.brier : null,
      roc_auc: riskEval ? riskEval.auc : null,
      multi_feature_brier_score: multiRiskEval ? multiRiskEval.brier : null,
      multi_feature_roc_auc: multiRiskEval ? multiRiskEval.auc : null,
    },
    daily: rows,
  };
}

/**
 * Export a report as CSV.
 * @param {object} report - from buildReport()
 */
export function exportCSV(report) {
  const csv = toCSV(report.daily);
  const header = `# LoadPulse Report: ${report.meta.athlete} (${report.meta.sport})\n` +
    `# Generated: ${report.meta.generated}\n` +
    `# ACWR-Only Brier: ${report.summary.brier_score?.toFixed(4) ?? 'N/A'} | AUC: ${report.summary.roc_auc?.toFixed(4) ?? 'N/A'}\n` +
    `# Multi-Feature Brier: ${report.summary.multi_feature_brier_score?.toFixed(4) ?? 'N/A'} | AUC: ${report.summary.multi_feature_roc_auc?.toFixed(4) ?? 'N/A'}\n`;
  downloadFile(header + csv, `loadpulse-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.csv`, 'text/csv');
}

/**
 * Export a report as JSON.
 * @param {object} report - from buildReport()
 */
export function exportJSON(report) {
  downloadFile(
    JSON.stringify(report, null, 2),
    `loadpulse-${report.meta.athlete.toLowerCase().replace(/\s+/g, '-')}.json`,
    'application/json'
  );
}
