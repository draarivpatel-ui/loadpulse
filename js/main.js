/**
 * LoadPulse Main Application Controller
 * Wires the analytics engine to the UI.
 */

import {
  ewmaACWR, coupledACWR, uncoupledACWR, acwrZone, couplingBias,
} from './engine/ewma.js';
import { banister, normalizeReadiness } from './engine/banister.js';
import {
  evaluateModel, evaluateModelHeldOut, injuryRisk,
  fitLogisticRegression, trainTestSplit, predictRisks,
  brierScore, rocAUC, rocCurve, calibrationBins, precisionRecallAtThreshold,
  baseRateBrier,
} from './engine/injury-risk.js';
import { getAllDatasets, getDataset, SPORT_PROFILES } from './engine/datasets.js';
import { parseCSV, rowsToLoadSeries, csvTemplate } from './engine/csv.js';
import { suggestTaper, validatePlan, projectACWR, SWEET_SPOT_MIN, SWEET_SPOT_MAX } from './engine/optimizer.js';
import {
  renderACWRChart, renderFitnessFatigueChart, renderROCChart,
  renderCalibrationChart, renderRiskMatrix, renderRiskZoneChart,
  renderOptimizerChart,
} from './charts/charts.js';
import { initTheme } from './ui/theme.js';
import { GuidedDemo } from './ui/demo.js';
import { buildReport, exportCSV, exportJSON, downloadFile } from './ui/export.js';

/* ============================================================
   State
   ============================================================ */

const state = {
  datasets: [],
  activeDataset: null,
  customDataset: null,
  analyses: {},
  optimizerLoads: [],
  currentTab: 'overview',
  pooledCoef: null,
};

/* ============================================================
   Helpers
   ============================================================ */

function $(id) { return document.getElementById(id); }

function fmt(v, d = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return 'N/A';
  return v.toFixed(d);
}

function zoneBadge(zone) {
  return `<span class="zone-badge ${zone}">${zone}</span>`;
}

function statCard(label, value, detail = '', valueClass = '') {
  return `<div class="stat-card">
    <div class="stat-label">${label}</div>
    <div class="stat-value ${valueClass}">${value}</div>
    ${detail ? `<div class="stat-detail">${detail}</div>` : ''}
  </div>`;
}

/* ============================================================
   Analysis computation
   ============================================================ */

/**
 * Fit a pooled logistic regression on the first 60% of ALL datasets'
 * seasonal history (multi-athlete training pool). Returns fitted coefficients.
 */
function fitPooledModel(datasets) {
  const allTrainX = [];
  const allTrainY = [];
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
    const { trainX, trainY } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
    allTrainX.push(...trainX);
    allTrainY.push(...trainY);
  }
  return fitLogisticRegression(allTrainX, allTrainY, {
    learningRate: 0.5,
    iterations: 3000,
    l2: 0.001,
  });
}

/**
 * Evaluate the pooled model on a single dataset's held-out final 40%.
 */
function evaluateHeldOut(ds, ewma, coef, thresholds = [0.1, 0.2, 0.3]) {
  const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
  const { testX, testY } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
  const predicted = predictRisks(testX, coef);
  const brier = brierScore(predicted, testY);
  const baselineBrier = baseRateBrier(testY);
  const auc = rocAUC(predicted, testY);
  const curve = rocCurve(predicted, testY);
  const bins = calibrationBins(predicted, testY, 10);
  const prAtThresholds = thresholds.map((t) => ({
    threshold: t,
    ...precisionRecallAtThreshold(predicted, testY, t),
  }));
  const fullPredicted = acwrFilled.map((a) => injuryRisk(a, coef));
  return {
    coef,
    predicted,
    actual: testY,
    fullPredicted,
    brier,
    baselineBrier,
    beatsBaseline: brier < baselineBrier,
    auc,
    curve,
    bins,
    prAtThresholds,
    trainSize: Math.floor(acwrFilled.length * 0.6),
    testSize: testX.length,
  };
}

function computeAnalysis(dataset, pooledCoef) {
  const { loads, injuries, dates } = dataset;
  const ewma = ewmaACWR(loads);
  const coupled = coupledACWR(loads);
  const uncoupled = uncoupledACWR(loads);
  const bias = couplingBias(loads);
  const ban = banister(loads);
  const riskEval = pooledCoef
    ? evaluateHeldOut(dataset, ewma, pooledCoef)
    : evaluateModelHeldOut(
        ewma.map((v) => (v === null ? 1.0 : v)),
        injuries,
        { thresholds: [0.1, 0.2, 0.3], trainFraction: 0.6 }
      );
  return { ewma, coupled, uncoupled, bias, banister: ban, riskEval, dates, loads, injuries };
}

function getActiveAnalysis() {
  const ds = state.activeDataset;
  if (!ds) return null;
  if (!state.analyses[ds.id]) {
    state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef);
  }
  return state.analyses[ds.id];
}

/* ============================================================
   Tab navigation
   ============================================================ */

function switchTab(tabName) {
  state.currentTab = tabName;
  document.querySelectorAll('.tab').forEach((t) => {
    const active = t.getAttribute('data-tab') === tabName;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.panel').forEach((p) => {
    const active = p.id === `panel-${tabName}`;
    p.classList.toggle('active', active);
    p.hidden = !active;
  });
  renderCurrentTab();
}

function renderCurrentTab() {
  switch (state.currentTab) {
    case 'overview': renderOverview(); break;
    case 'acwr': renderACWRPanel(); break;
    case 'fitness': renderFitnessPanel(); break;
    case 'risk': renderRiskPanel(); break;
    case 'optimizer': renderOptimizerPanel(); break;
    case 'data': renderDataPanel(); break;
  }
}

/* ============================================================
   Overview panel
   ============================================================ */

function renderOverview() {
  const statsEl = $('overview-stats');
  if (!statsEl) return;

  const athletes = state.datasets.map((ds) => {
    const a = state.analyses[ds.id] || (state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef));
    const lastIdx = ds.loads.length - 1;
    const acwr = a.ewma[lastIdx];
    const zone = acwrZone(acwr);
    const readinessNorm = normalizeReadiness(a.banister.readiness);
    return {
      name: ds.name,
      sport: ds.sport,
      acwr,
      zone,
      readiness: readinessNorm[lastIdx] ?? 50,
    };
  });

  // Summary stat cards
  const avgACWR = athletes.reduce((s, a) => s + (a.acwr ?? 0), 0) / athletes.length;
  const dangerCount = athletes.filter((a) => a.zone === 'danger').length;
  const sweetCount = athletes.filter((a) => a.zone === 'sweet').length;
  const totalInjuries = state.datasets.reduce(
    (s, ds) => s + ds.injuries.reduce((x, y) => x + y, 0), 0
  );

  statsEl.innerHTML = [
    statCard('Athletes Tracked', String(athletes.length), '4 synthetic seasons'),
    statCard('Avg ACWR (EWMA)', fmt(avgACWR), 'across all athletes', acwrZone(avgACWR)),
    statCard('Sweet Spot', `${sweetCount}/${athletes.length}`, 'athletes in 0.8-1.3 zone', 'sweet'),
    statCard('Danger Zone', `${dangerCount}/${athletes.length}`, 'athletes above 1.5 ACWR', dangerCount > 0 ? 'danger' : ''),
    statCard('Total Injuries', String(totalInjuries), 'across all seasons', totalInjuries > 0 ? 'caution' : ''),
  ].join('');

  renderRiskMatrix($('risk-matrix'), athletes);
}

/* ============================================================
   ACWR panel
   ============================================================ */

function renderACWRPanel() {
  const analysis = getActiveAnalysis();
  const ds = state.activeDataset;
  if (!analysis || !ds) return;

  const method = $('acwr-method').value;
  const { dates, ewma, coupled, uncoupled, bias } = analysis;

  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const danger = getComputedStyle(document.documentElement).getPropertyValue('--danger').trim();
  const caution = getComputedStyle(document.documentElement).getPropertyValue('--caution').trim();

  let series = [];
  if (method === 'ewma') {
    series = [{ name: 'EWMA ACWR', values: ewma, color: accent }];
  } else if (method === 'coupled') {
    series = [{ name: 'Coupled 7:28', values: coupled, color: caution }];
  } else if (method === 'uncoupled') {
    series = [{ name: 'Uncoupled 7:28', values: uncoupled, color: danger }];
  } else {
    series = [
      { name: 'EWMA', values: ewma, color: accent },
      { name: 'Coupled', values: coupled, color: caution, dash: '6 3' },
      { name: 'Uncoupled', values: uncoupled, color: danger, dash: '3 3' },
    ];
  }

  renderACWRChart($('acwr-chart'), { dates, series });

  // Coupling bias chart
  const couplingCard = $('coupling-card');
  if (method === 'compare' || method === 'coupled' || method === 'uncoupled') {
    couplingCard.hidden = false;
    renderACWRChart($('coupling-chart'), {
      dates,
      series: [{ name: 'Coupled - Uncoupled', values: bias, color: danger }],
      height: 220,
      zeroCentered: true,
    });
  } else {
    couplingCard.hidden = true;
  }

  // Stats
  const lastIdx = dates.length - 1;
  const curEwma = ewma[lastIdx];
  const curCoupled = coupled[lastIdx];
  const curUncoupled = uncoupled[lastIdx];
  const maxEwma = Math.max(...ewma.filter((v) => v !== null));
  const daysInDanger = ewma.filter((v) => v !== null && v > 1.5).length;

  $('acwr-stats').innerHTML = [
    statCard('Current EWMA ACWR', fmt(curEwma), zoneBadge(acwrZone(curEwma)), acwrZone(curEwma)),
    statCard('Current Coupled', fmt(curCoupled), zoneBadge(acwrZone(curCoupled)), acwrZone(curCoupled)),
    statCard('Current Uncoupled', fmt(curUncoupled), zoneBadge(acwrZone(curUncoupled)), acwrZone(curUncoupled)),
    statCard('Peak EWMA ACWR', fmt(maxEwma), 'season maximum', maxEwma > 1.5 ? 'danger' : maxEwma > 1.3 ? 'caution' : 'sweet'),
    statCard('Days in Danger', String(daysInDanger), 'EWMA ACWR > 1.5', daysInDanger > 0 ? 'danger' : 'sweet'),
    statCard('Coupling Bias (now)', fmt(curCoupled !== null && curUncoupled !== null ? curCoupled - curUncoupled : null, 3), 'coupled minus uncoupled'),
  ].join('');
}

/* ============================================================
   Fitness-Fatigue panel
   ============================================================ */

function renderFitnessPanel() {
  const analysis = getActiveAnalysis();
  const ds = state.activeDataset;
  if (!analysis || !ds) return;

  const { dates, banister: ban } = analysis;
  renderFitnessFatigueChart($('ff-chart'), {
    dates,
    fitness: ban.fitness,
    fatigue: ban.fatigue,
    readiness: ban.readiness,
  });

  const lastIdx = dates.length - 1;
  const curFit = ban.fitness[lastIdx];
  const curFat = ban.fatigue[lastIdx];
  const curReady = ban.readiness[lastIdx];
  const peakReady = Math.max(...ban.readiness);
  const peakReadyIdx = ban.readiness.indexOf(peakReady);
  const minReady = Math.min(...ban.readiness);

  // Find next peak readiness (for game day planning)
  const recentReadiness = ban.readiness.slice(-14);
  const trend = recentReadiness[recentReadiness.length - 1] - recentReadiness[0];

  $('ff-stats').innerHTML = [
    statCard('Fitness', fmt(curFit, 1), 'tau = 42 days', 'sweet'),
    statCard('Fatigue', fmt(curFat, 1), 'tau = 7 days', curFat > curFit ? 'danger' : 'caution'),
    statCard('Readiness', fmt(curReady, 1), 'base 50 + fit - fat', curReady > 50 ? 'sweet' : curReady > 30 ? 'caution' : 'danger'),
    statCard('Peak Readiness', fmt(peakReady, 1), `on ${dates[peakReadyIdx]}`, 'sweet'),
    statCard('Lowest Readiness', fmt(minReady, 1), 'season minimum', 'danger'),
    statCard('14-Day Trend', (trend >= 0 ? '+' : '') + fmt(trend, 1), trend >= 0 ? 'improving' : 'declining', trend >= 0 ? 'sweet' : 'danger'),
  ].join('');
}

/* ============================================================
   Injury Risk panel
   ============================================================ */

function renderRiskPanel() {
  const analysis = getActiveAnalysis();
  const ds = state.activeDataset;
  if (!analysis || !ds) return;

  const { riskEval, ewma, injuries, dates } = analysis;
  const threshold = parseFloat($('risk-threshold').value);

  renderROCChart($('roc-chart'), {
    fpr: riskEval.curve.fpr,
    tpr: riskEval.curve.tpr,
    auc: riskEval.auc,
  });

  renderCalibrationChart($('calibration-chart'), { bins: riskEval.bins });

  // Risk by zone
  const zoneData = { low: { count: 0, injuries: 0 }, sweet: { count: 0, injuries: 0 }, caution: { count: 0, injuries: 0 }, danger: { count: 0, injuries: 0 } };
  for (let i = 0; i < ewma.length; i++) {
    const v = ewma[i];
    if (v === null) continue;
    const z = acwrZone(v);
    if (zoneData[z]) {
      zoneData[z].count++;
      zoneData[z].injuries += injuries[i];
    }
  }
  const zones = Object.entries(zoneData)
    .filter(([, d]) => d.count > 0)
    .map(([zone, d]) => ({
      zone,
      count: d.count,
      injuries: d.injuries,
      rate: d.count > 0 ? d.injuries / d.count : 0,
    }));
  renderRiskZoneChart($('risk-zone-chart'), { zones });

  // Stats
  const pr = riskEval.prAtThresholds.find((p) => p.threshold === threshold) || riskEval.prAtThresholds[1];
  const totalInjuries = injuries.reduce((a, b) => a + b, 0);
  const baselineBrier = riskEval.baselineBrier ?? 0;
  const beatsBaseline = riskEval.beatsBaseline ?? (riskEval.brier < baselineBrier);

  $('risk-stats').innerHTML = [
    statCard('Brier Score', fmt(riskEval.brier, 4), `baseline: ${fmt(baselineBrier, 4)}`, beatsBaseline ? 'sweet' : 'danger'),
    statCard('Baseline Brier', fmt(baselineBrier, 4), 'base-rate reference', ''),
    statCard('ROC-AUC', fmt(riskEval.auc, 4), '0.5 = random, 1.0 = perfect', riskEval.auc > 0.8 ? 'sweet' : riskEval.auc > 0.7 ? 'caution' : 'danger'),
    statCard('Precision @ ' + threshold.toFixed(2), fmt(pr.precision, 3), `${pr.tp} TP / ${pr.fp} FP`, pr.precision > 0.3 ? 'sweet' : 'caution'),
    statCard('Recall @ ' + threshold.toFixed(2), fmt(pr.recall, 3), `${pr.tp} TP / ${pr.fn} FN`, pr.recall > 0.3 ? 'sweet' : 'caution'),
    statCard('F1 @ ' + threshold.toFixed(2), fmt(pr.f1, 3), 'harmonic mean', pr.f1 > 0.3 ? 'sweet' : 'caution'),
  ].join('');
}

/* ============================================================
   Optimizer panel
   ============================================================ */

function renderOptimizerPanel() {
  const ds = state.activeDataset;
  if (!ds) return;

  const analysis = getActiveAnalysis();
  const { dates, loads, ewma } = analysis;

  // Initialize optimizer loads if not set or dataset changed
  if (state.optimizerLoads.length !== 7 || state.optimizerDatasetId !== ds.id) {
    const recentAvg = loads.slice(-7).reduce((a, b) => a + b, 0) / 7;
    state.optimizerLoads = Array(7).fill(Math.round(recentAvg));
    state.optimizerDatasetId = ds.id;
  }

  renderOptimizerPlan();
  updateOptimizerProjection();
}

function renderOptimizerPlan() {
  const container = $('optimizer-plan');
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  container.innerHTML = state.optimizerLoads.map((load, i) => `
    <div class="plan-day">
      <div class="plan-day-label">Day ${i + 1} (${dayNames[i]})</div>
      <input type="number" class="plan-day-input" data-day="${i}"
        value="${load}" min="0" step="10" aria-label="Day ${i + 1} load">
      <div class="plan-day-acwr" id="plan-acwr-${i}">-</div>
    </div>
  `).join('');

  container.querySelectorAll('.plan-day-input').forEach((input) => {
    input.addEventListener('input', (e) => {
      const day = parseInt(e.target.getAttribute('data-day'), 10);
      state.optimizerLoads[day] = parseFloat(e.target.value) || 0;
      updateOptimizerProjection();
    });
  });
}

function updateOptimizerProjection() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const { dates, loads, ewma } = analysis;

  const projected = projectACWR(loads, state.optimizerLoads);

  // Update per-day ACWR labels
  for (let i = 0; i < 7; i++) {
    const el = $(`plan-acwr-${i}`);
    if (!el) continue;
    const v = projected[i];
    const zone = acwrZone(v);
    el.innerHTML = `ACWR: <strong style="color:var(--${zone === 'sweet' ? 'sweet' : zone === 'danger' ? 'danger' : zone === 'caution' ? 'caution' : 'low'})">${fmt(v)}</strong> ${zoneBadge(zone)}`;
  }

  // Status banner
  const currentACWR = ewma[ewma.length - 1];
  const finalACWR = projected[projected.length - 1];
  const statusEl = $('optimizer-status');
  const curZone = acwrZone(currentACWR);
  statusEl.className = `optimizer-status ${curZone}`;
  statusEl.innerHTML = `Current ACWR: <strong>${fmt(currentACWR)}</strong> ${zoneBadge(curZone)} &rarr; Projected Day 7 ACWR: <strong>${fmt(finalACWR)}</strong> ${zoneBadge(acwrZone(finalACWR))}`;

  // Chart
  const histSlice = ewma.slice(-21);
  const labelSlice = dates.slice(-21);
  renderOptimizerChart($('optimizer-chart'), {
    labels: labelSlice,
    historical: histSlice,
    projected,
  });

  // Validation
  const validation = validatePlan(loads, state.optimizerLoads);
  const valEl = $('optimizer-validation');
  if (validation.valid) {
    valEl.className = 'validation-box valid visible';
    valEl.innerHTML = '<strong>Plan valid.</strong> All 7 days project within safe ACWR bounds.';
  } else {
    valEl.className = 'validation-box invalid visible';
    valEl.innerHTML = `<strong>${validation.violations.length} violation(s):</strong><ul>${validation.violations.map((v) => `<li>${v}</li>`).join('')}</ul>`;
  }
}

function autoSuggestTaper() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const { loads } = analysis;

  const result = suggestTaper(loads, { days: 7, targetMax: SWEET_SPOT_MAX, targetMin: SWEET_SPOT_MIN });
  state.optimizerLoads = result.plan.map((p) => p.suggestedLoad);
  renderOptimizerPlan();
  updateOptimizerProjection();

  const statusEl = $('optimizer-status');
  statusEl.className = `optimizer-status ${acwrZone(result.currentACWR)}`;
  statusEl.innerHTML = `${result.message}<br>Projected Day 7 ACWR: <strong>${fmt(result.finalACWR)}</strong> ${zoneBadge(acwrZone(result.finalACWR))} &middot; Fitness preserved: <strong>${result.fitnessPreserved ? 'Yes' : 'No'}</strong> (${fmt(result.currentFitness, 0)} &rarr; ${fmt(result.projectedFitness, 0)})`;
}

function resetOptimizer() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const recentAvg = analysis.loads.slice(-7).reduce((a, b) => a + b, 0) / 7;
  state.optimizerLoads = Array(7).fill(Math.round(recentAvg));
  renderOptimizerPlan();
  updateOptimizerProjection();
}

/* ============================================================
   Data panel
   ============================================================ */

function renderDataPanel() {
  const ds = state.activeDataset;
  if (!ds) return;

  const preview = $('data-preview');
  const rows = ds.dates.slice(0, 20).map((date, i) =>
    `<tr><td>${date}</td><td>${ds.loads[i]}</td><td>${ds.injuries[i]}</td></tr>`
  ).join('');
  preview.innerHTML = `
    <table>
      <thead><tr><th>Date</th><th>Load</th><th>Injury</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p style="padding:8px 12px;font-size:0.75rem;color:var(--text-muted)">Showing first 20 of ${ds.dates.length} days</p>
  `;
}

/* ============================================================
   CSV Upload
   ============================================================ */

function handleCSVUpload(file) {
  const reader = new FileReader();
  const statusEl = $('upload-status');
  reader.onload = (e) => {
    try {
      const text = e.target.result;
      const { rows, errors } = parseCSV(text);
      if (errors.length > 0 && rows.length === 0) {
        statusEl.className = 'upload-status error';
        statusEl.textContent = 'Parse errors: ' + errors.slice(0, 3).join('; ');
        return;
      }
      const { loads, injuries, dates } = rowsToLoadSeries(rows);
      if (loads.length < 28) {
        statusEl.className = 'upload-status error';
        statusEl.textContent = `Need at least 28 days of data, got ${loads.length}.`;
        return;
      }
      const custom = {
        id: 'custom-upload',
        name: 'Custom Upload',
        sport: 'Custom',
        position: 'Athlete',
        days: loads.length,
        dates,
        loads,
        injuries,
      };
      state.customDataset = custom;
      // Add to datasets list if not already present
      const existing = state.datasets.findIndex((d) => d.id === 'custom-upload');
      if (existing >= 0) state.datasets[existing] = custom;
      else state.datasets.push(custom);
      state.activeDataset = custom;
      delete state.analyses['custom-upload'];
      populateAthleteSelects();
      setActiveDataset('custom-upload');
      statusEl.className = 'upload-status success';
      statusEl.textContent = `Loaded ${loads.length} days of data. ${errors.length > 0 ? errors.length + ' row(s) skipped.' : ''}`;
      switchTab('overview');
    } catch (err) {
      statusEl.className = 'upload-status error';
      statusEl.textContent = 'Failed to parse CSV: ' + err.message;
    }
  };
  reader.readAsText(file);
}

/* ============================================================
   Athlete selection
   ============================================================ */

function populateAthleteSelects() {
  const selects = ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete'];
  for (const id of selects) {
    const sel = $(id);
    if (!sel) continue;
    const current = sel.value;
    sel.innerHTML = state.datasets.map((ds) =>
      `<option value="${ds.id}">${ds.name} (${ds.sport})</option>`
    ).join('');
    if (current && state.datasets.find((d) => d.id === current)) {
      sel.value = current;
    } else if (state.activeDataset) {
      sel.value = state.activeDataset.id;
    }
  }
}

function setActiveDataset(id) {
  const ds = state.datasets.find((d) => d.id === id);
  if (!ds) return;
  state.activeDataset = ds;
  // Sync all selects
  for (const sid of ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete']) {
    const sel = $(sid);
    if (sel) sel.value = id;
  }
  renderCurrentTab();
}

/* ============================================================
   Export handlers
   ============================================================ */

function handleExportCSV() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const report = buildReport(ds, analysis);
  exportCSV(report);
}

function handleExportJSON() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const report = buildReport(ds, analysis);
  exportJSON(report);
}

/* ============================================================
   Initialization
   ============================================================ */

function init() {
  // Load datasets
  state.datasets = getAllDatasets();
  state.activeDataset = state.datasets[0];

  // Fit pooled logistic regression on first 60% of all athletes' data
  state.pooledCoef = fitPooledModel(state.datasets);

  // Pre-compute analyses using the pooled model
  for (const ds of state.datasets) {
    state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef);
  }

  // Theme
  initTheme(() => renderCurrentTab());

  // Tabs
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.getAttribute('data-tab')));
  });

  // Athlete selects
  populateAthleteSelects();
  for (const sid of ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete']) {
    const sel = $(sid);
    if (sel) sel.addEventListener('change', () => setActiveDataset(sel.value));
  }

  // ACWR method select
  $('acwr-method').addEventListener('change', renderACWRPanel);

  // Risk threshold select
  $('risk-threshold').addEventListener('change', renderRiskPanel);

  // Optimizer buttons
  $('opt-suggest').addEventListener('click', autoSuggestTaper);
  $('opt-reset').addEventListener('click', resetOptimizer);

  // CSV upload
  $('upload-btn').addEventListener('click', () => $('csv-file').click());
  $('csv-file').addEventListener('change', (e) => {
    if (e.target.files.length > 0) handleCSVUpload(e.target.files[0]);
  });
  $('template-btn').addEventListener('click', () => {
    downloadFile(csvTemplate(), 'loadpulse-template.csv', 'text/csv');
  });

  // Drag and drop
  const uploadZone = $('upload-zone');
  uploadZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadZone.classList.add('dragover');
  });
  uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
  uploadZone.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadZone.classList.remove('dragover');
    if (e.dataTransfer.files.length > 0) handleCSVUpload(e.dataTransfer.files[0]);
  });

  // Export buttons
  $('export-csv').addEventListener('click', handleExportCSV);
  $('export-json').addEventListener('click', handleExportJSON);

  // Guided demo
  const demo = new GuidedDemo((tab) => switchTab(tab));
  $('demo-btn').addEventListener('click', () => demo.open());

  // Service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline-only */ });
  }

  // Initial render
  switchTab('overview');
}

// Boot
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
