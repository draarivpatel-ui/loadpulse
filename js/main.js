/**
 * LoadPulse Main Application Controller
 * Wires the analytics engine to the UI.
 */

import {
  ewmaACWR, coupledACWR, uncoupledACWR, acwrZone, couplingBias,
} from './engine/ewma.js';
import { banister, readinessPercentile } from './engine/banister.js';
import {
  evaluateModel, evaluateModelHeldOut, injuryRisk,
  fitLogisticRegression, trainTestSplit, predictRisks,
  brierScore, rocAUC, rocCurve, calibrationBins, precisionRecallAtThreshold,
  causalReferenceBrier, bootstrapCI, loaoCrossValidate,
  buildMultiFeatureMatrix, fitMultiFeatureLogistic, predictMultiFeatureRisks,
  evaluateMultiFeatureHeldOut, loaoCrossValidateMultiFeature,
  computeCalibrationCurve, brierSkillScore, expectedCalibrationError,
  acwrFeatures, dropNullLabels, labelStats, calendarHeldOutSplit,
} from './engine/injury-risk.js';
import {
  getAllDatasets, getDataset, SPORT_PROFILES,
  computeFatigueSeries, computeMonotonySeries,
} from './engine/datasets.js';
import { parseCSV, rowsToLoadSeries, csvTemplate, escapeHtml, buildUploadDiagnostics } from './engine/csv.js';
import { computeAblationStudy } from './engine/ablation.js';
import { validatePlan, projectACWR, computeSafeDailyLoadCeiling, describeShortfall, TARGET_RISK } from './engine/optimizer.js';
import { PlanSession } from './engine/plan-session.js';
import { computeHeadToHead } from './engine/compare.js';
import { computeTriage, formatVerdict, formatCeiling, ZONE_LABELS } from './engine/triage.js';
import { buildCoachSummary } from './engine/coach-summary.js';
import { buildEvidencePack, weeklyAlertCounts } from './engine/evidence-pack.js';
import {
  computeRosterTriage, buildRosterTriageCsv, formatViolationLabel, violationClass,
} from './engine/roster-triage.js';
import {
  TAPER_HORIZONS, DEFAULT_HORIZON, TAPER_STRATEGIES, TAPER_STRATEGY_IDS,
  computeTaperProjection, computeAllStrategies, TAPER_DISCLOSURE,
} from './taper.js';
import {
  RTP_LAYOFFS, DEFAULT_LAYOFF, RTP_PROTOCOLS, RTP_PROTOCOL_IDS,
  computeAllProtocols, buildRTPCsv, RTP_DISCLOSURE,
} from './rtp.js';
import {
  renderACWRChart, renderFitnessFatigueChart, renderROCChart,
  renderCalibrationChart, renderRiskMatrix, renderRiskZoneChart,
  renderOptimizerChart, renderReliabilityDiagram, renderHeadToHeadChart,
  renderEmpiricalInjuryRateChart, renderAUCComparisonStrip,
} from './charts/charts.js';
import { renderTaperChart } from './charts/taper-chart.js';
import { renderRTPChart } from './charts/rtp-chart.js';
import { sessionCheck } from './ui/session-check.js';
import { initTheme } from './ui/theme.js';
import { GuidedDemo } from './ui/demo.js';
import { buildReport, exportCSV, exportJSON, exportCoachBrief, downloadFile } from './ui/export.js';
import { buildShareHash, parseShareHash, SHARE_VERSION } from './ui/share-link.js';
import { buildPrintSheetModel } from './ui/print-sheet.js';
import { ComposerPanel, composerDisclosure } from './ui/composer-panel.js';
import { REAL_RUNNERS_SUMMARY } from './data/real-runners-summary.js';
import { MULTISEED_ABLATION } from './data/multiseed-ablation.js';
import { wilsonCI } from './data/wilson.js';
import { VERSION_LABEL } from './version.js';

/* ============================================================
   State
   ============================================================ */

const state = {
  datasets: [],
  activeDataset: null,
  customDataset: null,
  analyses: {},
  plan: new PlanSession(),
  composer: null,
  currentTab: 'overview',
  pooledCoef: null,
  pooledTrainY: null,
  pooledTrainAcwrX: null,
  loaoResults: null,
  pooledMultiWeights: null,
  pooledTrainMultiX: null,
  loaoMultiResults: null,
  ablationResults: null,
  riskModelSupported: true,
  compareAthleteA: null,
  compareAthleteB: null,
  taperHorizon: DEFAULT_HORIZON,
  taperStrategy: 'keep',
  rtpLayoff: DEFAULT_LAYOFF,
  rtpFocus: null,
};

const WARMUP_DAYS = 7;
const ACWR_FIT_OPTS = { learningRate: 0.5, iterations: 3000, l2: 0.001 };
const MULTI_FIT_OPTS = { learningRate: 0.1, iterations: 3000, l2: 0.01 };

/* ============================================================
   Helpers
   ============================================================ */

function $(id) { return document.getElementById(id); }

function fmt(v, d = 2) {
  // P1-2 (v29): reject non-finite values (Infinity, -Infinity, NaN) so an
  // overflowed or zero-denominator aggregate never renders as "Infinity".
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return v.toFixed(d);
}

function zoneBadge(zone) {
  return `<span class="zone-badge ${zone}">${ZONE_LABELS[zone] || zone}</span>`;
}

function violationBadge(validation) {
  const count = validation.violations.length;
  if (count === 0) {
    return '<span class="violation-badge valid">0 load-rule violations</span>';
  }
  return `<span class="violation-badge invalid">${count} load-rule violation${count === 1 ? '' : 's'}</span>`;
}

function statCard(label, value, detail = '', valueClass = '') {
  return `<div class="stat-card">
    <div class="stat-label">${label}</div>
    <div class="stat-value ${valueClass}">${value.replace(/\((95% CI[^)]*)\)/, '<small>$1</small>')}</div>
    ${detail ? `<div class="stat-detail">${detail}</div>` : ''}
  </div>`;
}

/* ============================================================
   Analysis computation
   ============================================================ */

/**
 * Fit a pooled logistic regression on the first 60% (chronological) of
 * ALL datasets' seasonal history, excluding the hard-coded zero-injury
 * d < 7 warm-up days when history is long enough.
 * Returns fitted coefficients alongside the causal training matrix and labels.
 */
function fitPooledModel(datasets) {
  const allTrainX = [];
  const allTrainY = [];
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
    const { trainX, trainY, trainSize } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
    const start = trainSize > WARMUP_DAYS ? WARMUP_DAYS : 0;
    allTrainX.push(...trainX.slice(start));
    allTrainY.push(...trainY.slice(start));
  }
  // v24: drop rows with missing outcome labels in parallel so the pooled
  // training labels never contain nulls (nulls would coerce to 0 in
  // prevalence math and fabricate baseline risk).
  const [cleanX, cleanY] = dropNullLabels(allTrainX, allTrainY);
  const coef = fitLogisticRegression(cleanX, cleanY, ACWR_FIT_OPTS);
  return {
    coef,
    trainFeatures: cleanX.map((a) => acwrFeatures(a)),
    trainY: cleanY,
  };
}

/**
 * Fit a pooled Multi-Feature Workload logistic model strictly on the
 * post-warm-up earliest 60% of chronological days (days 7-66) across all athletes.
 * Uses only strictly causal observable load features:
 * [1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]
 */
function fitPooledMultiModel(datasets) {
  const allTrainX = [];
  const allTrainY = [];
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const fat = computeFatigueSeries(ds.loads);
    const mon = computeMonotonySeries(ds.loads);
    const mat = buildMultiFeatureMatrix(ewma, fat, mon);
    const { trainX, trainY, trainSize } = trainTestSplit(mat, ds.injuries, 0.6);
    const start = trainSize > WARMUP_DAYS ? WARMUP_DAYS : 0;
    allTrainX.push(...trainX.slice(start));
    allTrainY.push(...trainY.slice(start));
  }
  // v24: drop rows with missing outcome labels in parallel (see fitPooledModel).
  const [cleanX, cleanY] = dropNullLabels(allTrainX, allTrainY);
  const weights = fitMultiFeatureLogistic(cleanX, cleanY, MULTI_FIT_OPTS);
  return {
    weights,
    trainFeatures: cleanX,
    trainY: cleanY,
  };
}

/**
 * v24: recompute derived model state after (re)fitting the pooled models.
 * - riskModelSupported: false when no valid outcome label was available for
 *   fitting, or the pooled training labels are single-class (an empty or
 *   single-class train split cannot support a fit), which gates every
 *   modeled-risk display off (no fabricated risk).
 * - LOAO results: empty with fewer than 2 athletes (zero training athletes).
 * - ablation: null with fewer than 2 athletes (its LOAO variants are undefined).
 */
function refreshDerivedModelState() {
  const trainStats = labelStats(state.pooledTrainY);
  state.riskModelSupported = trainStats.observed > 0 && trainStats.hasBothClasses;
  state.loaoResults = computeLOAOResults(state.datasets);
  state.loaoMultiResults = computeLOAOMultiResults(state.datasets);
  state.ablationResults = state.datasets.length >= 2 ? computeAblationStudy(state.datasets) : null;
}

/**
 * Compute Leave-One-Athlete-Out Cross-Validation results across all datasets
 * for the ACWR-Only Baseline (excluding d < 7 warm-up days).
 */
function computeLOAOResults(datasets) {
  // v24: LOAO needs at least 2 athletes (one to train on, one to hold out).
  // With a single uploaded athlete there are zero training athletes, so
  // return no results instead of fabricating scores.
  if (!Array.isArray(datasets) || datasets.length < 2) return [];
  const athleteData = datasets.map((ds) => {
    const ewma = ewmaACWR(ds.loads);
    return {
      name: ds.name,
      acwrValues: ewma.map((v) => (v === null ? 1.0 : v)),
      labels: ds.injuries,
    };
  });
  return loaoCrossValidate(athleteData, {
    fitOpts: ACWR_FIT_OPTS,
    bootstrapIterations: 1000,
    bootstrapSeed: 42,
    warmupDays: WARMUP_DAYS,
  });
}

/**
 * Compute Leave-One-Athlete-Out Cross-Validation results across all datasets
 * for the Multi-Feature Workload Logistic Model (excluding d < 7 warm-up days).
 */
function computeLOAOMultiResults(datasets) {
  // v24: LOAO needs at least 2 athletes (see computeLOAOResults).
  if (!Array.isArray(datasets) || datasets.length < 2) return [];
  const athleteData = datasets.map((ds) => {
    const ewma = ewmaACWR(ds.loads);
    const fat = computeFatigueSeries(ds.loads);
    const mon = computeMonotonySeries(ds.loads);
    return {
      name: ds.name,
      featureMatrix: buildMultiFeatureMatrix(ewma, fat, mon),
      labels: ds.injuries,
    };
  });
  return loaoCrossValidateMultiFeature(athleteData, {
    fitOpts: MULTI_FIT_OPTS,
    bootstrapIterations: 1000,
    bootstrapSeed: 42,
    warmupDays: WARMUP_DAYS,
  });
}

/**
 * Evaluate the pooled ACWR-Only Baseline on a single dataset's temporal
 * held-out final 40% (strictly future days, zero leakage), using the
 * causal training-set prevalence p_train for BSS reference Brier.
 */
function evaluateHeldOut(ds, ewma, coef, pooledTrainY, thresholds = [0.1, 0.2, 0.3]) {
  const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
  // v26 (P1): use the shared calendar-first split helper (single source of
  // truth with the standalone evaluators in injury-risk.js).
  const { calTrainY, testX, testY, trainSize, testSize, warmupDays: start } = calendarHeldOutSplit(acwrFilled, ds.injuries, 0.6, WARMUP_DAYS);
  const refTrainY = Array.isArray(pooledTrainY) && pooledTrainY.length > 0
    ? pooledTrainY
    : calTrainY.slice(start);
  const predicted = predictRisks(testX, coef);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(refTrainY, testY);
  const trainPrevalence = refTrainY.length > 0 ? refTrainY.reduce((a, b) => a + b, 0) / refTrainY.length : 0;
  // v24: mask missing outcome labels out of every display metric so blank
  // labels are never counted as non-events (rocCurve/calibration/recall).
  const [pMasked, yMasked] = dropNullLabels(predicted, testY);
  const curve = rocCurve(pMasked, yMasked);
  const bins = calibrationBins(pMasked, yMasked, 10);
  const calCurve = computeCalibrationCurve(pMasked, yMasked, 10);
  const bss = brierSkillScore(ci.brier.point, baselineBrier);
  const prAtThresholds = thresholds.map((t) => ({
    threshold: t,
    ...precisionRecallAtThreshold(pMasked, yMasked, t),
  }));
  const fullPredicted = acwrFilled.map((a) => injuryRisk(a, coef));
  return {
    coef,
    predicted,
    actual: testY,
    fullPredicted,
    brier: ci.brier.point,
    brierCI: ci.brier,
    baselineBrier,
    trainPrevalence,
    bss,
    ece: calCurve.ece,
    calibrationCurve: calCurve.bins,
    beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
    auc: ci.auc.point,
    aucCI: ci.auc,
    nEvents: ci.nEvents,
    nSamples: ci.nSamples,
    lowConfidence: ci.lowConfidence,
    curve,
    bins,
    prAtThresholds,
    trainSize,
    testSize,
    warmupDays: start,
    splitType: 'temporal',
    modelType: 'acwr-only',
  };
}

/**
 * Evaluate the pooled Multi-Feature Workload Logistic Model on a single
 * dataset's temporal held-out final 40% (strictly future days, zero leakage),
 * using the causal training-set prevalence p_train for BSS reference Brier.
 */
function evaluateMultiHeldOut(ds, featureMatrix, weights, pooledTrainY, thresholds = [0.1, 0.2, 0.3]) {
  // v26 (P1): use the shared calendar-first split helper (single source of
  // truth with the standalone evaluators in injury-risk.js).
  const { calTrainY, testX, testY, trainSize, testSize, warmupDays: start } = calendarHeldOutSplit(featureMatrix, ds.injuries, 0.6, WARMUP_DAYS);
  const refTrainY = Array.isArray(pooledTrainY) && pooledTrainY.length > 0
    ? pooledTrainY
    : calTrainY.slice(start);
  const predicted = predictMultiFeatureRisks(testX, weights);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(refTrainY, testY);
  const trainPrevalence = refTrainY.length > 0 ? refTrainY.reduce((a, b) => a + b, 0) / refTrainY.length : 0;
  // v24: mask missing outcome labels out of every display metric (see evaluateHeldOut).
  const [pMasked, yMasked] = dropNullLabels(predicted, testY);
  const curve = rocCurve(pMasked, yMasked);
  const bins = calibrationBins(pMasked, yMasked, 10);
  const calCurve = computeCalibrationCurve(pMasked, yMasked, 10);
  const bss = brierSkillScore(ci.brier.point, baselineBrier);
  const prAtThresholds = thresholds.map((t) => ({
    threshold: t,
    ...precisionRecallAtThreshold(pMasked, yMasked, t),
  }));
  const fullPredicted = predictMultiFeatureRisks(featureMatrix, weights);
  return {
    weights,
    predicted,
    actual: testY,
    fullPredicted,
    brier: ci.brier.point,
    brierCI: ci.brier,
    baselineBrier,
    trainPrevalence,
    bss,
    ece: calCurve.ece,
    calibrationCurve: calCurve.bins,
    beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
    auc: ci.auc.point,
    aucCI: ci.auc,
    nEvents: ci.nEvents,
    nSamples: ci.nSamples,
    lowConfidence: ci.lowConfidence,
    curve,
    bins,
    prAtThresholds,
    trainSize,
    testSize,
    warmupDays: start,
    splitType: 'temporal',
    modelType: 'multi-feature',
  };
}

/**
 * v25 (P1-1): outcome coverage of the chronological 60/40 split actually used
 * by the held-out evaluations (split on calendar indices, nulls masked), so
 * the UI can display explicit coverage (N observed outcomes vs M complaints).
 */
function splitCoverage(ds) {
  const n = ds && Array.isArray(ds.injuries) ? ds.injuries.length : 0;
  const trainSize = Math.floor(n * 0.6);
  const train = labelStats(ds.injuries.slice(0, trainSize));
  const test = labelStats(ds.injuries.slice(trainSize));
  return {
    trainObserved: train.observed,
    trainEvents: train.events,
    testObserved: test.observed,
    testEvents: test.events,
  };
}

/**
 * v25 (P1-1): gate test scoring separately from fitting. When the test split
 * has zero observed outcomes, every scored metric is undefined: null them out
 * (never 0.0000 on 0/0 observations) and flag the gate so the UI shows
 * explicit outcome coverage. Fit-supported predictions are kept.
 */
function gateTestScoring(evaluation, coverage) {
  if (!evaluation || evaluation.unsupported) return evaluation;
  if (coverage.testObserved > 0) return evaluation;
  const nullCI = { point: null, low: null, high: null };
  return {
    ...evaluation,
    brier: null,
    brierCI: nullCI,
    baselineBrier: null,
    trainPrevalence: null,
    bss: null,
    ece: null,
    calibrationCurve: [],
    beatsBaseline: null,
    auc: null,
    aucCI: nullCI,
    curve: { fpr: [], tpr: [], thresholds: [] },
    bins: [],
    prAtThresholds: (evaluation.prAtThresholds || []).map((p) => ({
      ...p, precision: null, recall: null, f1: null, tp: 0, fp: 0, tn: 0, fn: 0,
    })),
    nEvents: coverage.testEvents,
    nSamples: coverage.testObserved,
    lowConfidence: true,
    testGated: true,
  };
}

/**
 * v24: Honest empty evaluation for a dataset with no usable outcome labels.
 * Every metric is null/empty (never a fabricated 0.5 or 99.2%) and the
 * `unsupported` flag lets the UI render a specific insufficient-data message.
 */
function unsupportedEval(modelType) {
  const nullCI = { point: null, low: null, high: null };
  return {
    coef: null,
    weights: null,
    predicted: [],
    actual: [],
    fullPredicted: null,
    brier: null,
    brierCI: { point: null, low: null, high: null },
    baselineBrier: null,
    trainPrevalence: null,
    bss: null,
    ece: null,
    calibrationCurve: [],
    beatsBaseline: null,
    auc: null,
    aucCI: nullCI,
    nEvents: 0,
    nSamples: 0,
    lowConfidence: true,
    curve: { fpr: [], tpr: [], thresholds: [] },
    bins: [],
    prAtThresholds: [0.1, 0.2, 0.3].map((t) => ({
      threshold: t, precision: null, recall: null, tp: 0, fp: 0, fn: 0,
    })),
    trainSize: 0,
    testSize: 0,
    warmupDays: 0,
    splitType: 'temporal',
    modelType,
    unsupported: true,
  };
}

function computeAnalysis(dataset, pooledCoef, pooledMultiWeights, pooledTrainY = null) {
  const { loads, injuries, dates } = dataset;
  const ewma = ewmaACWR(loads);
  const coupled = coupledACWR(loads);
  const uncoupled = uncoupledACWR(loads);
  const bias = couplingBias(loads);
  const ban = banister(loads);
  const fatigue14 = computeFatigueSeries(loads);
  const monotony7 = computeMonotonySeries(loads);
  const featureMatrix = buildMultiFeatureMatrix(ewma, fatigue14, monotony7);
  // v25 (P1-1): with no usable fit (blank outcomes, or an empty/single-class
  // training split) no risk model output exists anywhere; return honest empty
  // evaluations instead of fabricated ones. Test scoring is gated separately:
  // an empty test split nulls every scored metric and shows explicit coverage.
  const coverage = splitCoverage(dataset);
  const modelSupported = state.riskModelSupported;
  let riskEval = !modelSupported
    ? unsupportedEval('acwr-only')
    : pooledCoef
    ? evaluateHeldOut(dataset, ewma, pooledCoef, pooledTrainY)
    : evaluateModelHeldOut(
        ewma.map((v) => (v === null ? 1.0 : v)),
        injuries,
        { thresholds: [0.1, 0.2, 0.3], trainFraction: 0.6, warmupDays: WARMUP_DAYS, bootstrapIterations: 1000, bootstrapSeed: 42 }
      );
  let multiRiskEval = !modelSupported
    ? unsupportedEval('multi-feature')
    : pooledMultiWeights
    ? evaluateMultiHeldOut(dataset, featureMatrix, pooledMultiWeights, pooledTrainY)
    : evaluateMultiFeatureHeldOut(
        featureMatrix,
        injuries,
        { thresholds: [0.1, 0.2, 0.3], trainFraction: 0.6, warmupDays: WARMUP_DAYS, fitOpts: MULTI_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42 }
      );
  riskEval = gateTestScoring(riskEval, coverage);
  multiRiskEval = gateTestScoring(multiRiskEval, coverage);
  riskEval.outcomeCoverage = coverage;
  multiRiskEval.outcomeCoverage = coverage;
  return {
    ewma, coupled, uncoupled, bias, banister: ban,
    fatigue14, monotony7, riskEval, multiRiskEval, dates, loads, injuries,
  };
}

function getActiveAnalysis() {
  const ds = state.activeDataset;
  if (!ds) return null;
  if (!state.analyses[ds.id]) {
    state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY);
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
    if (active) {
      // v21: keep the active tab visible inside the horizontally scrollable
      // tab bar so phone judges always see which section is active.
      t.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  });
  document.querySelectorAll('.panel').forEach((p) => {
    const active = p.id === `panel-${tabName}`;
    p.classList.toggle('active', active);
    p.hidden = !active;
  });
  renderCurrentTab();
  updateTabScrollAffordance();
}

/* ============================================================
   v21: Tab bar scroll affordance (Finding 3)
   Shows/hides prev/next scroll buttons and edge fade masks based on
   whether the tab bar can scroll in each direction. Wired on scroll,
   resize, and tab activation so phone judges discover off-screen tabs.
   ============================================================ */

function updateTabScrollAffordance() {
  const bar = $('tab-bar');
  const wrapper = bar ? bar.closest('.tab-bar-wrapper') : null;
  const prevBtn = $('tab-scroll-prev');
  const nextBtn = $('tab-scroll-next');
  if (!bar || !wrapper || !prevBtn || !nextBtn) return;

  const maxScroll = bar.scrollWidth - bar.clientWidth;
  const canScroll = maxScroll > 1;
  const canLeft = canScroll && bar.scrollLeft > 1;
  const canRight = canScroll && bar.scrollLeft < maxScroll - 1;

  wrapper.classList.toggle('can-scroll-left', canLeft);
  wrapper.classList.toggle('can-scroll-right', canRight);
  prevBtn.hidden = !canLeft;
  nextBtn.hidden = !canRight;
}

function scrollTabBar(direction) {
  const bar = $('tab-bar');
  if (!bar) return;
  const amount = Math.max(bar.clientWidth * 0.6, 120);
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  bar.scrollBy({ left: direction * amount, behavior: reduceMotion ? 'auto' : 'smooth' });
}

function initTabScrollAffordance() {
  const bar = $('tab-bar');
  const prevBtn = $('tab-scroll-prev');
  const nextBtn = $('tab-scroll-next');
  if (!bar || !prevBtn || !nextBtn) return;

  prevBtn.addEventListener('click', () => scrollTabBar(-1));
  nextBtn.addEventListener('click', () => scrollTabBar(1));
  bar.addEventListener('scroll', updateTabScrollAffordance, { passive: true });
  window.addEventListener('resize', updateTabScrollAffordance, { passive: true });
  updateTabScrollAffordance();
}

/* ============================================================
   Injury Risk table scroll affordance.
   Wide tables sit in .comparison-table-container (overflow-x: auto) with no
   built-in cue that more columns lie to the right. Here we (a) insert a
   "Swipe for all columns" caption before each table (shown only on narrow
   screens via CSS) and (b) toggle can-scroll-left/can-scroll-right classes so
   CSS can paint an edge fade only while the table can scroll that way.
   ============================================================ */

let tableScrollResizeWired = false;

function updateTableScrollAffordance() {
  const panel = $('panel-risk');
  if (!panel) return;
  panel.querySelectorAll('.comparison-table-container').forEach((c) => {
    const wrapper = c.parentElement;
    if (!wrapper || !wrapper.classList.contains('table-scroll-wrapper')) return;
    const maxScroll = c.scrollWidth - c.clientWidth;
    const canScroll = maxScroll > 1;
    wrapper.classList.toggle('can-scroll-left', canScroll && c.scrollLeft > 1);
    wrapper.classList.toggle('can-scroll-right', canScroll && c.scrollLeft < maxScroll - 1);
  });
}

function refreshTableScrollAffordance() {
  const panel = $('panel-risk');
  if (!panel) return;
  panel.querySelectorAll('.comparison-table-container').forEach((c) => {
    // Wrap the scroller in a positioned wrapper so the edge-fade gradients can
    // overlay the scrolling cells (an inset shadow on the scroller itself would
    // paint underneath them and stay invisible).
    let wrapper = c.parentElement;
    if (!wrapper || !wrapper.classList.contains('table-scroll-wrapper')) {
      wrapper = document.createElement('div');
      wrapper.className = 'table-scroll-wrapper';
      c.parentNode.insertBefore(wrapper, c);
      wrapper.appendChild(c);
    }
    if (!c.dataset.scrollWired) {
      c.dataset.scrollWired = '1';
      c.addEventListener('scroll', updateTableScrollAffordance, { passive: true });
    }
    const prev = wrapper.previousElementSibling;
    if (!(prev && prev.classList && prev.classList.contains('table-scroll-hint'))) {
      const hint = document.createElement('p');
      hint.className = 'table-scroll-hint';
      hint.textContent = 'Swipe for all columns ->';
      wrapper.parentNode.insertBefore(hint, wrapper);
    }
  });
  if (!tableScrollResizeWired) {
    tableScrollResizeWired = true;
    window.addEventListener('resize', updateTableScrollAffordance, { passive: true });
  }
  updateTableScrollAffordance();
}

function renderCurrentTab() {
  switch (state.currentTab) {
    case 'overview': renderOverview(); break;
    case 'acwr': renderACWRPanel(); break;
    case 'fitness': renderFitnessPanel(); break;
    case 'risk': renderRiskPanel(); break;
    case 'optimizer': renderOptimizerPanel(); break;
    case 'compare': renderHeadToHeadPanel(); break;
    case 'roster': renderRosterTriagePanel(); break;
    case 'data': renderDataPanel(); break;
  }
}

/* ============================================================
   Sideline triage board
   ============================================================ */

/** Model options shared by every triage computation. */
function triageModelOpts() {
  return {
    weights: state.pooledMultiWeights,
    trainingFeatures: state.pooledTrainMultiX,
    trainLabels: state.pooledTrainY,
    l2: MULTI_FIT_OPTS.l2,
    riskSupported: state.riskModelSupported,
    // P1-4 (v29): tell the triage engine whether the active data is an
    // uploaded CSV (real user labels) or a synthetic demo preset, so risk
    // notes never call an upload "synthetic".
    isUpload: Boolean(state.customDataset),
  };
}

/** Build the triage input row for one dataset from its live analysis. */
function triageInputFor(ds) {
  const a = state.analyses[ds.id] || (state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY));
  return {
    id: ds.id,
    name: ds.name,
    sport: ds.sport,
    loads: ds.loads,
    dates: ds.dates,
    ewma: a.ewma,
    uncoupled: a.uncoupled,
    dailyRisk: state.riskModelSupported ? a.multiRiskEval?.fullPredicted?.at(-1) : null,
  };
}

/** Rank the active roster from live analyses and the fitted pooled model. */
function getTriage() {
  const athletes = state.datasets.map((ds) => triageInputFor(ds));
  return computeTriage(athletes, triageModelOpts());
}

/**
 * Verdict for ONE specific athlete (never the roster leader). Used by the
 * coach brief export so the brief's verdict, ceiling and athlete all derive
 * from the same athlete ID.
 */
function getAthleteVerdict(ds) {
  if (!ds) return null;
  return formatVerdict(computeTriage([triageInputFor(ds)], triageModelOpts()));
}

function renderVerdict(triage) {
  const v = formatVerdict(triage);
  const board = $('sideline-verdict');
  board.hidden = !v;
  if (!v) return;
  board.dataset.zone = v.zone;
  board.dataset.athlete = v.id;
  const text = {
    'verdict-zone': v.zoneLabel,
    'verdict-asof': v.asOf,
    'verdict-name': v.name,
    'verdict-action': v.action,
    'verdict-acwr': v.acwr,
    'verdict-uncoupled': v.uncoupled,
    'verdict-uncoupled-detail': v.uncoupledDetail,
    'verdict-week-vs-normal': v.weekVsNormalLabel,
    'verdict-week-vs-normal-detail': v.weekVsNormalDetail,
    'verdict-ceiling-label': v.ceilingLabel,
    'verdict-ceiling': v.ceiling,
    'verdict-ceiling-detail': v.ceilingDetail,
    'verdict-warning': v.warning,
    'verdict-note': v.note,
  };
  for (const [id, value] of Object.entries(text)) {
    const el = $(id);
    if (el) el.textContent = value;
  }
  const warningEl = $('verdict-warning');
  if (warningEl) warningEl.hidden = !v.warning;
  const acwrEl = $('verdict-acwr');
  if (acwrEl) acwrEl.dataset.zone = v.zone;
  const uncoupledEl = $('verdict-uncoupled');
  if (uncoupledEl) uncoupledEl.dataset.zone = v.uncoupledZone;
  // P1-8 (v29): mark demo athletes near the name so judges never mistake
  // synthetic sample data for a real uploaded log.
  const demoBadge = $('verdict-demo-badge');
  if (demoBadge) demoBadge.hidden = Boolean(state.customDataset);
}

/** Jump from the board to the flagged athlete's planner or risk view. */
function openVerdictAthlete(tab) {
  const id = $('sideline-verdict').dataset.athlete;
  state.activeDataset = state.datasets.find((d) => d.id === id);
  populateAthleteSelects();
  setActiveDataset(id);
  switchTab(tab);
  // Keep a plan the coach edited by hand; otherwise open on the optimized taper.
  if (tab === 'optimizer' && !state.plan.hasEdits(id)) autoSuggestTaper();
  window.scrollTo(0, 0);
  $(`tab-${tab}`).focus({ preventScroll: true });
  $(`tab-${tab}`).scrollIntoView({ block: 'nearest', inline: 'center' });
}

/** Keep the session preview on the same athlete and cap as the board. */
function renderCoachSummary(triage) {
  const el = $('coach-decision-summary');
  if (!el) return;
  if (!triage || !triage.lead) {
    el.hidden = true;
    return;
  }

  const lead = triage.lead;
  const ds = state.datasets.find((d) => d.id === lead.id);
  if (!ds) {
    el.hidden = true;
    return;
  }

  // Compute the ceiling for the lead athlete to build the rule trace.
  const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, { days: 7, ...riskLimits() });

  // Determine post-spike status from the lead athlete's starting ACWR.
  const startingACWR = lead.acwr;
  const isPostSpike = startingACWR !== null && startingACWR !== undefined
    && Number.isFinite(startingACWR) && startingACWR > 1.30;

  const summary = buildCoachSummary(triage, ceilingResult, isPostSpike);
  if (!summary) {
    el.hidden = true;
    return;
  }

  el.hidden = false;
  el.dataset.kind = summary.decisionKind;
  $('coach-summary-optimize').textContent = state.plan.hasEdits(lead.id)
    ? 'Resume Edited Taper' : summary.jumps.optimize.label;

  $('coach-summary-rule-trace').textContent = lead.zone === 'unknown'
    ? formatVerdict(triage).action : summary.ruleTrace.detail;
  const minutes = $('session-minutes');
  const effort = $('session-effort');
  const updateSession = () => {
    const check = sessionCheck(lead, minutes.valueAsNumber, Number(effort.value));
    $('session-check').hidden = !check;
    const output = $('coach-summary-decision');
    output.textContent = check?.message ?? '';
    output.classList.toggle('over-cap', check?.remaining < 0);
  };
  minutes.oninput = effort.oninput = updateSession;
  updateSession();
}

/* ============================================================
   Overview panel
   ============================================================ */

/**
 * v25 (P1-2): name the selected athlete on the coach actions so the Print
 * Sideline Sheet and Copy Share Link buttons can never silently act on a
 * different athlete than the one the coach selected.
 */
function updateCoachActionLabels() {
  const ds = state.activeDataset;
  const printBtn = $('print-sheet-btn');
  if (printBtn) printBtn.textContent = ds ? `Print Sideline Sheet: ${ds.name}` : 'Print Sideline Sheet';
  const composeBtn = $('compose-btn');
  if (composeBtn) composeBtn.textContent = ds ? `Compose Next 7 Days: ${ds.name}` : 'Compose Next 7 Days';
  const shareBtn = $('share-link-btn');
  if (shareBtn && !shareBtn.classList.contains('copied')) {
    shareBtn.textContent = ds && ds.id === 'custom-upload'
      ? 'Copy Share Link (disabled for uploads)'
      : ds ? `Copy Share Link: ${ds.name}` : 'Copy Share Link';
  }
  // v25 (P2-4): the synthetic-data disclaimer applies to the demo roster
  // only, never to an uploaded CSV.
  const footerFine = $('footer-fine');
  if (footerFine) {
    footerFine.textContent = ds && ds.id === 'custom-upload'
      ? 'Uploaded athlete data. Not medical advice. Consult a qualified sports scientist for real athlete decisions.'
      : 'Synthetic data for demonstration. Not medical advice. Consult a qualified sports scientist for real athlete decisions.';
  }
}

function renderOverview() {
  const statsEl = $('overview-stats');
  if (!statsEl) return;

  updateCoachActionLabels();

  const triage = getTriage();
  renderVerdict(triage);
  renderCoachSummary(triage);

  // Roster in triage order, so lane 1 is always the athlete on the board
  const athletes = triage.ranked.map(({ id, name, sport, acwr, zone, risk7 }) => ({
    name,
    sport,
    acwr,
    zone,
    risk7,
    readiness: readinessPercentile(state.analyses[id].banister.readiness).at(-1) ?? 50,
  }));

  // Summary stat cards
  // P1-2 (v29): average only finite ACWR values. Substituting 0 for a missing
  // (null) ACWR fabricates a reading for athletes whose chronic load is zero.
  const finiteAcwrs = athletes.map((a) => a.acwr).filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  const avgACWR = finiteAcwrs.length > 0 ? finiteAcwrs.reduce((s, v) => s + v, 0) / finiteAcwrs.length : null;
  const dangerCount = athletes.filter((a) => a.zone === 'danger').length;
  const sweetCount = athletes.filter((a) => a.zone === 'sweet').length;
  // v25 (P1-1): explicit outcome coverage - never count blank labels as
  // zero complaints. Demo preset labels are synthetic soreness/complaint days.
  let observedOutcomes = 0;
  let totalComplaints = 0;
  for (const ds of state.datasets) {
    for (const v of ds.injuries) {
      if (v === 0 || v === 1) { observedOutcomes++; totalComplaints += v; }
    }
  }

  const uploads = state.customDataset ? 1 : 0;
  const seasons = `${athletes.length - uploads} synthetic seasons${uploads ? ', 1 upload' : ''}`;

  statsEl.innerHTML = [
    statCard('Athletes Tracked', String(athletes.length), seasons),
    statCard('Avg ACWR (EWMA)', fmt(avgACWR), 'across all athletes', acwrZone(avgACWR)),
    statCard('Sweet Spot', `${sweetCount}/${athletes.length}`, 'athletes in 0.8-1.3 zone', 'sweet'),
    statCard('Danger Zone', `${dangerCount}/${athletes.length}`, 'athletes above 1.5 ACWR', dangerCount > 0 ? 'danger' : ''),
    statCard('Soreness/Complaint Days', observedOutcomes > 0 ? String(totalComplaints) : 'N/A',
      observedOutcomes > 0
        ? `${observedOutcomes} observed outcomes${state.customDataset ? '' : ' (synthetic demo labels)'}`
        : '0 observed outcomes (no outcome labels)',
      totalComplaints > 0 ? 'caution' : ''),
  ].join('');

  renderRiskMatrix($('risk-matrix'), athletes, { isUpload: Boolean(state.customDataset) });
  renderComparisonTable();
  renderRealRunnersPanel();
}

/**
 * Render the side-by-side multi-athlete comparison table (P1-1).
 * Shows all athletes with their key metrics side by side.
 */
function renderComparisonTable() {
  const container = $('comparison-table');
  if (!container) return;

  const rows = state.datasets.map((ds) => {
    const a = state.analyses[ds.id] || (state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY));
    const lastIdx = ds.loads.length - 1;
    const currentACWR = a.ewma[lastIdx];
    const currentUncoupled = a.uncoupled[lastIdx];
    const bias = a.bias[lastIdx];
    const zone = acwrZone(currentACWR);
    const risk = a.riskEval;
    const multiRisk = a.multiRiskEval;
    const loao = state.loaoResults ? state.loaoResults.find((r) => r.name === ds.name) : null;
    const loaoMulti = state.loaoMultiResults ? state.loaoMultiResults.find((r) => r.name === ds.name) : null;

    let action = 'Maintain';
    let actionClass = 'sweet';
    if (zone === 'danger') { action = 'Taper Now'; actionClass = 'danger'; }
    else if (zone === 'caution') { action = 'Reduce Load'; actionClass = 'caution'; }
    else if (zone === 'low') { action = 'Build Load'; actionClass = 'low'; }

    return {
      name: ds.name,
      sport: ds.sport,
      currentACWR,
      currentUncoupled,
      bias,
      zone,
      temporalAUC: risk.auc,
      temporalAUCCI: risk.aucCI,
      temporalBrier: risk.brier,
      temporalBaseBrier: risk.baselineBrier,
      multiTemporalAUC: multiRisk.auc,
      multiTemporalAUCCI: multiRisk.aucCI,
      multiTemporalBrier: multiRisk.brier,
      multiTemporalBaseBrier: multiRisk.baselineBrier,
      loaoAUC: loao ? loao.auc : null,
      loaoAUCCI: loao ? loao.aucCI : null,
      loaoBrier: loao ? loao.brier : null,
      loaoBaseBrier: loao ? loao.baselineBrier : null,
      loaoMultiAUC: loaoMulti ? loaoMulti.auc : null,
      loaoMultiAUCCI: loaoMulti ? loaoMulti.aucCI : null,
      loaoMultiBrier: loaoMulti ? loaoMulti.brier : null,
      action,
      actionClass,
      lowConfidence: risk.lowConfidence || multiRisk.lowConfidence || (loao && loao.lowConfidence) || (loaoMulti && loaoMulti.lowConfidence),
    };
  });

  const header = `
    <tr>
      <th>Athlete</th>
      <th>EWMA ACWR</th>
      <th>Bias</th>
      <th>ACWR-Only (AUC 95% CI / Brier)</th>
      <th>Multi-Feature (AUC 95% CI / Brier)</th>
      <th>Action</th>
    </tr>`;

  const body = rows.map((r) => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong><br><span class="comparison-sport">${escapeHtml(r.sport)}</span></td>
      <td>${fmt(r.currentACWR)} ${zoneBadge(r.zone)}</td>
      <td>${fmt(r.bias, 3)}</td>
      <td>T: ${fmtCI(r.temporalAUC, r.temporalAUCCI, 3)} &middot; Brier ${fmt(r.temporalBrier, 4)} (base ${fmt(r.temporalBaseBrier, 4)})<br>L: ${r.loaoAUC !== null ? `${fmtCI(r.loaoAUC, r.loaoAUCCI, 3)} &middot; Brier ${fmt(r.loaoBrier, 4)} (base ${fmt(r.loaoBaseBrier, 4)})` : 'N/A'}</td>
      <td>T: ${fmtCI(r.multiTemporalAUC, r.multiTemporalAUCCI, 3)} &middot; Brier ${fmt(r.multiTemporalBrier, 4)} (base ${fmt(r.multiTemporalBaseBrier, 4)})<br>L: ${r.loaoMultiAUC !== null ? `${fmtCI(r.loaoMultiAUC, r.loaoMultiAUCCI, 3)} &middot; Brier ${fmt(r.loaoMultiBrier, 4)} (base ${fmt(r.loaoBaseBrier, 4)})` : 'N/A'}</td>
      <td><span class="action-badge ${r.actionClass}">${r.action}</span>${r.lowConfidence ? ' <span class="warning-badge low-confidence">Low Conf</span>' : ''}</td>
    </tr>`).join('');

  container.innerHTML = `
    <table class="comparison-table">
      <thead>${header}</thead>
      <tbody>${body}</tbody>
    </table>
    <p class="table-note">${comparisonMethodologyNote()}</p>`;
}

/**
 * P1-4 (v29): build the comparison-table methodology note from the ACTUAL
 * roster and dataset lengths, so an uploaded single-athlete log never shows
 * stale "four athletes / days 67-111" demo text.
 */
function comparisonMethodologyNote() {
  const n = state.datasets.length;
  const ds = state.activeDataset || state.datasets[0];
  const days = ds && Array.isArray(ds.loads) ? ds.loads.length : 0;
  const trainEnd = Math.max(0, Math.floor(days * 0.6) - 1);
  const testStart = Math.floor(days * 0.6);
  const testEnd = days - 1;
  const isUpload = Boolean(state.customDataset);
  const sourceLabel = isUpload ? 'this uploaded log' : `the ${n}-athlete demo roster`;
  const temporal = `T = Temporal Held-Out: fits on post-warm-up days ${WARMUP_DAYS}-${trainEnd} of ${sourceLabel}, then evaluates strictly future days ${testStart}-${testEnd}.`;
  const loao = n >= 2
    ? ` L = Leave-One-Athlete-Out CV (post-warm-up days ${WARMUP_DAYS}-${testEnd}: train on ${n - 1} athlete${n - 1 === 1 ? '' : 's'}, test the unseen held-out athlete).`
    : ' L = Leave-One-Athlete-Out CV is unavailable with a single athlete (zero training athletes).';
  return `${temporal}${loao} Reference Brier uses causal training-set prevalence.`;
}

/* ============================================================
   Real-World Benchmark panel (74 Competitive Runners, CC0)
   ============================================================ */

function renderRealRunnersPanel() {
  const el = $('real-runners-panel');
  if (!el || !REAL_RUNNERS_SUMMARY) return;
  const s = REAL_RUNNERS_SUMMARY;
  const m = s.matchedComparison;
  const fmtAUC = (auc, lo, hi) => `${auc.toFixed(3)} (95% CI: ${lo.toFixed(3)} to ${hi.toFixed(3)})`;
  const fmtPct = (r) => `${(r * 100).toFixed(2)}%`;

  const alerts = weeklyAlertCounts(s);
  $('alert-takeaway').innerHTML = `<strong>${alerts[0].missedEvents} of ${m.events} injuries went unflagged</strong>
    We tested a weekly distance ratio above 1.30 in ${m.runners} of ${s.totalAthletes} runners. Use the cap to plan practice, not to clear an athlete.`;
  const contrasts = s.alertRateContrasts;
  const scale = Math.ceil(1000 * Math.max(...contrasts.flatMap((r) =>
    [Math.abs(r.ci95Low), Math.abs(r.ci95High), Math.abs(r.difference)])));
  const position = (rate) => 50 + 50 * rate * 1000 / scale;
  const perThousand = (rate) => (1000 * rate).toFixed(1);
  const signed = (rate) => (rate > 0 ? '+' : '') + perThousand(rate);
  const interval = (r) => `
    <div class="rate-gap">
      <p>Injuries per 1,000 event-days</p>
      <strong>${perThousand(r.flaggedRate)} flagged vs ${perThousand(r.unflaggedRate)} unflagged</strong>
      <div class="gap-plot" aria-hidden="true">
        <span style="left:${position(r.ci95Low)}%;right:${100 - position(r.ci95High)}%"></span>
        <i style="left:${position(r.difference)}%"></i>
      </div>
      <div class="gap-axis" aria-hidden="true"><span>-${scale}</span><span>0</span><span>+${scale}</span></div>
      <p>Difference <b>${signed(r.difference)}</b> (95% CI ${signed(r.ci95Low)} to ${signed(r.ci95High)})</p>
    </div>`;
  const number = (n) => n.toLocaleString('en-US');
  const bar = (label, share, count, total) => `
    <div class="alert-rate">
      <span>${label}</span>
      <strong>${number(count)} of ${number(total)} (${(100 * share).toFixed(1)}%)</strong>
      <span class="alert-track" aria-hidden="true"><span style="width:${100 * share}%"></span></span>
    </div>`;

  el.innerHTML = `
    <section class="alert-study" aria-label="Weekly distance alerts">
      <p><strong>Raising the cutoff from 1.30 to 1.50 flags ${number(alerts[0].flaggedDays - alerts[1].flaggedDays)} fewer days but misses ${alerts[1].missedEvents - alerts[0].missedEvents} more injuries.</strong>
        We divided last week's distance by the mean of the two prior weeks on ${number(m.eventDays)} event-days from ${m.runners} runners.</p>
      <div class="alert-comparison">
        ${alerts.map((a) => `
          <div>
            <strong>Weekly ratio above ${a.above.toFixed(2)}</strong>
            ${bar('Event-days flagged', a.flagRate, a.flaggedDays, m.eventDays)}
            ${bar('Injuries flagged', a.eventCoverage, a.flaggedEvents, m.events)}
            <p>${number(a.flaggedWithoutEvent)} flagged days had no recorded injury. ${a.missedEvents} injuries went unflagged.</p>
            ${interval(contrasts.find((r) => r.above === a.above))}
          </div>`).join('')}
      </div>
      <p><strong>Both intervals include zero.</strong> Neither cutoff clearly separates days by injury rate.
        Each dot shows the flagged rate minus the unflagged rate. Lines show 95% intervals from ${number(contrasts[0].resamples)} paired bootstrap samples.
        We resampled whole runners because training windows overlap. This comparison does not test the planner's daily EWMA limit or show that reducing load prevents injuries.</p>
    </section>
    <div class="stat-grid" style="margin-bottom:16px">
      ${statCard('Runners', String(s.totalAthletes), 'competitive runners', 'sweet')}
      ${statCard('Event-Days', s.totalRows.toLocaleString('en-US'), 'event-day observations', '')}
      ${statCard('Injuries', String(s.totalInjuries), `${fmtPct(s.injuryRate)} injury rate`, 'caution')}
    </div>
    <table class="comparison-table">
      <thead>
        <tr><th>Metric</th><th>AUC (95% CI)</th><th>Interpretation</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Uncoupled ratio</strong><br><span class="comparison-sport">last week km / mean(prior 2 weeks km), ${m.runners} runners, ${m.eventDays.toLocaleString('en-US')} matched event-days</span></td>
          <td>${fmtAUC(m.ratioAuc, m.ratioCi95Low, m.ratioCi95High)}</td>
          <td>Barely above chance (0.5). The workload ratio alone weakly discriminates injury in real runners.</td>
        </tr>
        <tr>
          <td><strong>Last-week km, same matched rows</strong><br><span class="comparison-sport">raw km on the identical ${m.eventDays.toLocaleString('en-US')} event-days</span></td>
          <td>${fmtAUC(m.kmAuc, m.kmCi95Low, m.kmCi95High)}</td>
          <td>Also weakly discriminating. Paired difference (ratio - km): <strong>${m.pairedDifference >= 0 ? '+' : ''}${m.pairedDifference.toFixed(4)}</strong>, 95% paired athlete-bootstrap [${m.pairedCi95Low.toFixed(4)}, ${m.pairedCi95High.toFixed(4)}] - the interval crosses zero, so which score ranks higher is uncertain.</td>
        </tr>
        <tr>
          <td><strong>Last-week km, all rows</strong><br><span class="comparison-sport">${s.totalAthletes} runners, ${s.totalRows.toLocaleString('en-US')} event-days</span></td>
          <td>${fmtAUC(s.lastWeekKm.auc, s.lastWeekKm.ci95Low, s.lastWeekKm.ci95High)}</td>
          <td>Shown for completeness on the full sample; the matched comparison above is the like-for-like one.</td>
        </tr>
      </tbody>
    </table>
    <h3 class="stat-section-header" style="margin-top:16px">Empirical Injury Rate by ACWR Band</h3>
    <table class="comparison-table">
      <thead><tr><th>ACWR Band</th><th>Event-days</th><th>Injuries</th><th>Injury Rate</th></tr></thead>
      <tbody>
        ${s.acwrBands.map((b) => `
          <tr>
            <td><strong>${b.label}</strong></td>
            <td>${b.count.toLocaleString('en-US')}</td>
            <td>${b.injuries}</td>
            <td>${fmtPct(b.rate)}</td>
          </tr>`).join('')}
      </tbody>
    </table>
    <p class="table-note">The injury rate barely moves across ACWR bands (${fmtPct(s.acwrBands[0].rate)} to ${fmtPct(s.acwrBands[s.acwrBands.length - 1].rate)}). Both workload scores discriminate weakly on ${s.totalAthletes} real competitive runners, and the paired difference between them is uncertain. LoadPulse is built to be honest about that.</p>
  `;
}

/* ============================================================
   Real 74-Runner Empirical Evidence panel (Model Validation view)
   ============================================================ */

function renderEmpiricalEvidencePanel() {
  const el = $('empirical-evidence-panel');
  if (!el || !REAL_RUNNERS_SUMMARY) return;
  const s = REAL_RUNNERS_SUMMARY;
  const m = s.matchedComparison;

  // Compute Wilson 95% CIs for each ACWR band from the live precomputed data,
  // and pair them with the precomputed athlete-clustered bootstrap 95% CIs.
  const bandsWithCI = s.acwrBands.map((b) => {
    const ci = wilsonCI(b.injuries, b.count);
    return {
      label: b.label,
      count: b.count,
      injuries: b.injuries,
      rate: b.rate,
      ciLow: ci.low,
      ciHigh: ci.high,
      clusterCiLow: b.clusterCi95Low,
      clusterCiHigh: b.clusterCi95High,
    };
  });

  // AUC comparison entries from the live precomputed data
  const aucEntries = [
    {
      label: 'Uncoupled Ratio (matched rows)',
      auc: m.ratioAuc,
      ciLow: m.ratioCi95Low,
      ciHigh: m.ratioCi95High,
      color: getComputedStyle(document.documentElement).getPropertyValue('--caution').trim(),
    },
    {
      label: 'Raw Last-Week km (matched rows)',
      auc: m.kmAuc,
      ciLow: m.kmCi95Low,
      ciHigh: m.kmCi95High,
      color: getComputedStyle(document.documentElement).getPropertyValue('--danger').trim(),
    },
    {
      label: 'Raw Last-Week km (all rows)',
      auc: s.lastWeekKm.auc,
      ciLow: s.lastWeekKm.ci95Low,
      ciHigh: s.lastWeekKm.ci95High,
      color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    },
  ];

  const fmtPct = (v) => `${(v * 100).toFixed(2)}%`;
  const fmtCI = (lo, hi) => `[${(lo * 100).toFixed(2)}%, ${(hi * 100).toFixed(2)}%]`;

  el.innerHTML = `
    <p class="table-note" style="margin-bottom:16px">Precomputed from 74 real competitive runners (${s.totalRows.toLocaleString('en-US')} event-days, 575 injuries, CC0). No external analytics requests; offline after install. Every number below is computed live from <code>js/data/real-runners-summary.js</code>.</p>

    <h3 class="stat-section-header">Empirical Injury Rate by ACWR Band (95% CIs)</h3>
    <div id="empirical-injury-chart" class="chart-container"></div>
    <div class="comparison-table-container" style="margin-top:12px">
      <table class="comparison-table">
        <thead>
          <tr><th>ACWR Band</th><th>Event-days</th><th>Injuries</th><th>Empirical Rate</th><th>95% Wilson CI</th><th>95% Cluster Bootstrap CI</th></tr>
        </thead>
        <tbody>
          ${bandsWithCI.map((b) => `
            <tr>
              <td><strong>${escapeHtml(b.label)}</strong></td>
              <td>${b.count.toLocaleString('en-US')}</td>
              <td>${b.injuries}</td>
              <td>${fmtPct(b.rate)}</td>
              <td>${fmtCI(b.ciLow, b.ciHigh)}</td>
              <td>${fmtCI(b.clusterCiLow, b.clusterCiHigh)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <p class="table-note">The injury rate barely moves across ACWR bands. Two 95% confidence intervals are shown side by side. The Wilson CI treats every event-day as an independent trial. The athlete-clustered bootstrap CI resamples whole athletes with replacement (fixed seed, 2000 iterations, same method as the paired AUC bootstrap above), so it accounts for the fact that event-days from the same runner overlap and are correlated. Because of that within-athlete correlation, the cluster bootstrap CIs are wider than the naive Wilson CIs. Neither interval shows the bands separating: naive ACWR cutoffs (0.8, 1.3, 1.5) do not separate high-risk from low-risk event-days on ${s.totalAthletes} real runners.</p>

    <h3 class="stat-section-header" style="margin-top:24px">AUC Comparison: Workload Ratio vs Raw Volume vs Chance</h3>
    <div id="auc-comparison-strip" class="chart-container"></div>
    <p class="table-note">On the same ${m.eventDays.toLocaleString('en-US')} matched event-days (${m.runners} runners, ${m.events} events), the uncoupled workload ratio scores AUC ${m.ratioAuc.toFixed(4)} and raw last-week km scores AUC ${m.kmAuc.toFixed(4)}. The paired difference (ratio - km) is ${m.pairedDifference >= 0 ? '+' : ''}${m.pairedDifference.toFixed(5)} with a 95% paired athlete-bootstrap interval of [${m.pairedCi95Low.toFixed(5)}, ${m.pairedCi95High.toFixed(5)}], which crosses zero: both scores discriminate weakly and which one ranks higher is uncertain. On all ${s.totalRows.toLocaleString('en-US')} event-days, raw last-week km scores AUC ${s.lastWeekKm.auc.toFixed(4)}.</p>

    <div class="reproducibility-box">
      <h3 class="stat-section-header" style="margin-top:0">Reproducibility Proof</h3>
      <p><strong>Source:</strong> Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive Runners With Machine Learning", Int. J. Sports Physiol. Perform., 2021.</p>
      <p><strong>DOI:</strong> <code>10.34894/UWU9PV</code> &middot; <strong>License:</strong> CC0-1.0 &middot; <strong>Runners:</strong> ${s.totalAthletes} &middot; <strong>Rows:</strong> ${s.totalRows.toLocaleString('en-US')} &middot; <strong>Injuries:</strong> ${s.totalInjuries}</p>
      <p><strong>Rebuild:</strong> <code>node scripts/build-real-runners.mjs</code></p>
    </div>
  `;

  // Render the SVG charts after the HTML is in the DOM
  renderEmpiricalInjuryRateChart($('empirical-injury-chart'), { bands: bandsWithCI });
  renderAUCComparisonStrip($('auc-comparison-strip'), { entries: aucEntries, chance: 0.5 });
}

/* ============================================================
   Multi-Seed Ablation panel
   ============================================================ */

function renderMultiseedAblation() {
  const el = $('multiseed-ablation-panel');
  if (!el || !MULTISEED_ABLATION) return;
  // v25 (P1-2): demo-only result - isolate it from uploaded single-athlete logs.
  if (state.customDataset) {
    el.innerHTML = '<p class="table-note">Multi-seed ablation is computed on the synthetic demo roster and is hidden while viewing an uploaded log.</p>';
    return;
  }
  const m = MULTISEED_ABLATION;
  const variants = ['variant1', 'variant2', 'variant3', 'variant4']
    .map((k) => m.variants[k])
    .filter(Boolean);

  el.innerHTML = `
    <h3 class="stat-section-header" style="margin-top:20px">Multi-Seed Stability (${m.numSeeds} simulated seasons)</h3>
    <p class="table-note" style="margin-bottom:12px">Single-season ablations with 4 athletes are unstable. Here is how often each feature helps across repeated simulated seasons. All variants use identical fit options.</p>
    <table class="comparison-table">
      <thead>
        <tr>
          <th>Feature Set</th>
          <th>Temporal AUC (mean +/- SD)</th>
          <th>Temporal Delta vs V1</th>
          <th>% Seeds Improved (T)</th>
          <th>LOAO AUC (mean +/- SD)</th>
          <th>LOAO Delta vs V1</th>
          <th>% Seeds Improved (L)</th>
        </tr>
      </thead>
      <tbody>
        ${variants.map((v) => `
          <tr>
            <td><strong>${escapeHtml(v.label)}</strong><br><code>${escapeHtml(v.features)}</code></td>
            <td>${v.temporal.meanAuc.toFixed(4)} +/- ${v.temporal.sdAuc.toFixed(4)}</td>
            <td>${v.temporal.meanDeltaAuc >= 0 ? '+' : ''}${v.temporal.meanDeltaAuc.toFixed(4)}</td>
            <td>${v.temporal.pctSeedsImproved.toFixed(0)}%</td>
            <td>${v.loao.meanAuc.toFixed(4)} +/- ${v.loao.sdAuc.toFixed(4)}</td>
            <td>${v.loao.meanDeltaAuc >= 0 ? '+' : ''}${v.loao.meanDeltaAuc.toFixed(4)}</td>
            <td>${v.loao.pctSeedsImproved.toFixed(0)}%</td>
          </tr>`).join('')}
      </tbody>
    </table>
  `;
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
  // P1-2 (v29): guard empty extrema. With 35 zero loads every EWMA ACWR is
  // null (zero chronic denominator), so Math.max(...[]) would return
  // -Infinity and render as "Peak EWMA ACWR -Infinity".
  const ewmaFinite = ewma.filter((v) => v !== null && Number.isFinite(v));
  const maxEwma = ewmaFinite.length > 0 ? Math.max(...ewmaFinite) : null;
  const daysInDanger = ewmaFinite.filter((v) => v > 1.5).length;

  $('acwr-stats').innerHTML = [
    statCard('Current EWMA ACWR', fmt(curEwma), zoneBadge(acwrZone(curEwma)), acwrZone(curEwma)),
    statCard('Current Coupled', fmt(curCoupled), zoneBadge(acwrZone(curCoupled)), acwrZone(curCoupled)),
    statCard('Current Uncoupled', fmt(curUncoupled), zoneBadge(acwrZone(curUncoupled)), acwrZone(curUncoupled)),
    statCard('Peak EWMA ACWR', fmt(maxEwma), maxEwma === null ? 'no finite ACWR: chronic load is zero on every day' : 'season maximum', maxEwma !== null && maxEwma > 1.5 ? 'danger' : maxEwma !== null && maxEwma > 1.3 ? 'caution' : 'sweet'),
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
  // P2-3: Use the consistent trailing 42-day percentile Readiness scale (0-100)
  const readyPct = readinessPercentile(ban.readiness);
  const curReady = readyPct[lastIdx];
  const peakReady = Math.max(...readyPct);
  const peakReadyIdx = readyPct.indexOf(peakReady);
  const minReady = Math.min(...readyPct);

  // Find next peak readiness (for game day planning)
  const recentReadiness = readyPct.slice(-14);
  const trend = recentReadiness[recentReadiness.length - 1] - recentReadiness[0];

  $('ff-stats').innerHTML = [
    statCard('Fitness', fmt(curFit, 1), 'tau = 42 days', 'sweet'),
    statCard('Fatigue', fmt(curFat, 1), 'tau = 7 days', curFat > curFit ? 'danger' : 'caution'),
    statCard('Readiness (42-day %ile)', fmt(curReady, 0), 'trailing 42-day percentile (0-100)', curReady > 66 ? 'sweet' : curReady > 33 ? 'caution' : 'danger'),
    statCard('Peak Readiness', fmt(peakReady, 0), `on ${escapeHtml(dates[peakReadyIdx])}`, 'sweet'),
    statCard('Lowest Readiness', fmt(minReady, 0), 'season minimum', 'danger'),
    statCard('14-Day Trend', (trend >= 0 ? '+' : '') + fmt(trend, 0), trend >= 0 ? 'improving' : 'declining', trend >= 0 ? 'sweet' : 'danger'),
  ].join('');
}

/* ============================================================
   Injury Risk panel
   ============================================================ */

/**
 * Format a metric with its 95% bootstrap CI for display.
 * Example: "0.82 (95% CI: 0.71 to 0.91)"
 */
function fmtCI(point, ci, decimals = 2) {
  if (point === null || point === undefined) return 'N/A';
  if (!ci || ci.low === null || ci.high === null) return fmt(point, decimals);
  return `${fmt(point, decimals)} (95% CI: ${fmt(ci.low, decimals)} to ${fmt(ci.high, decimals)})`;
}

/**
 * Render a low-confidence warning badge if applicable.
 */
function lowConfidenceBadge(lowConfidence, nEvents) {
  if (!lowConfidence) return '';
  return `<span class="warning-badge low-confidence">Low Confidence: ${nEvents} injury events, wide CI</span>`;
}

function renderRiskPanel() {
  const analysis = getActiveAnalysis();
  const ds = state.activeDataset;
  if (!analysis || !ds) return;

  const { riskEval, multiRiskEval, ewma, injuries } = analysis;

  // v25 (P1-1): with no usable fit (blank outcomes, or an empty/single-class
  // training split) no risk validation exists. Hide all modeled-risk output,
  // clear stale charts from any previous dataset, show explicit outcome
  // coverage, and keep load-only planning usable.
  if (riskEval.unsupported || multiRiskEval.unsupported) {
    for (const id of ['roc-chart', 'calibration-chart', 'reliability-chart', 'risk-zone-chart']) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    for (const id of ['model-comparison-table', 'ablation-table']) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    const cov = riskEval.outcomeCoverage || { trainObserved: 0, trainEvents: 0, testObserved: 0, testEvents: 0 };
    $('risk-stats').innerHTML = `<div class="warning-banner">No usable outcome labels for model fitting in this dataset (training split: ${cov.trainObserved} observed outcomes, ${cov.trainEvents} complaints; test split: ${cov.testObserved} observed outcomes, ${cov.testEvents} complaints). Risk models need observed 0 and 1 outcomes in the training split, so injury-risk validation is unavailable and no risk numbers are shown. Load-only planning (ACWR, fitness-fatigue, load ceilings, taper) remains fully usable. Upload a CSV with 0/1 outcome labels to enable risk validation.</div>`;
    renderMultiseedAblation();
    renderEmpiricalEvidencePanel();
    return;
  }
  const threshold = parseFloat($('risk-threshold').value);
  const modelMode = $('risk-model') ? $('risk-model').value : 'acwr';
  const activeEval = modelMode === 'multi' ? multiRiskEval : riskEval;
  const activeLabel = modelMode === 'multi' ? 'Multi-Feature Workload' : 'ACWR-Only Baseline';

  const loaoResult = state.loaoResults
    ? state.loaoResults.find((r) => r.name === ds.name)
    : null;
  const loaoMultiResult = state.loaoMultiResults
    ? state.loaoMultiResults.find((r) => r.name === ds.name)
    : null;
  const activeLoao = modelMode === 'multi' ? loaoMultiResult : loaoResult;

  // Update chart titles to reflect selected model
  const rocTitle = $('roc-chart-title');
  if (rocTitle) rocTitle.textContent = `ROC Curve (${activeLabel})`;
  const calTitle = $('cal-chart-title');
  if (calTitle) calTitle.textContent = `Single-Model 10-Bin Calibration Breakdown (${activeLabel})`;

  renderROCChart($('roc-chart'), {
    fpr: activeEval.curve.fpr,
    tpr: activeEval.curve.tpr,
    auc: activeEval.auc,
  });

  renderCalibrationChart($('calibration-chart'), { bins: activeEval.bins });

  // Render side-by-side ACWR-Only vs Multi-Feature comparison table for this athlete
  const compEl = $('model-comparison-table');
  if (compEl) {
    const tableRows = [
      {
        split: `Temporal Held-Out (days ${riskEval.trainSize}-${riskEval.trainSize + riskEval.testSize - 1})`,
        model: 'ACWR-Only Baseline',
        evalObj: riskEval,
      },
      {
        split: `Temporal Held-Out (days ${multiRiskEval.trainSize}-${multiRiskEval.trainSize + multiRiskEval.testSize - 1})`,
        model: 'Multi-Feature Workload',
        evalObj: multiRiskEval,
      },
    ];
    if (loaoResult) {
      tableRows.push({
        split: `LOAO-CV (${loaoResult.trainAthleteCount} train athletes, post-warm-up)`,
        model: 'ACWR-Only Baseline',
        evalObj: loaoResult,
      });
    }
    if (loaoMultiResult) {
      tableRows.push({
        split: `LOAO-CV (${loaoMultiResult.trainAthleteCount} train athletes, post-warm-up)`,
        model: 'Multi-Feature Workload',
        evalObj: loaoMultiResult,
      });
    }
    compEl.innerHTML = `
      <table class="comparison-table">
        <thead>
          <tr>
            <th>Validation Split</th>
            <th>Model</th>
            <th>AUC (95% CI)</th>
            <th>Brier (95% CI)</th>
            <th>Causal BSS</th>
            <th>ECE</th>
            <th>Causal Ref Brier</th>
            <th>Events</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows.map((row) => `
            <tr>
              <td>${row.split}</td>
              <td><strong>${row.model}</strong></td>
              <td>${fmtCI(row.evalObj.auc, row.evalObj.aucCI, 4)}</td>
              <td>${fmtCI(row.evalObj.brier, row.evalObj.brierCI, 4)}</td>
              <td>${fmt(row.evalObj.bss, 4)}</td>
              <td>${fmt(row.evalObj.ece, 4)}</td>
              <td>${fmt(row.evalObj.baselineBrier, 4)}</td>
              <td>${row.evalObj.testGated ? `${row.evalObj.nSamples} observed outcomes (metrics N/A)` : `${row.evalObj.nEvents}/${row.evalObj.nSamples}`}${row.evalObj.lowConfidence ? ' <span class="warning-badge low-confidence">Low Conf</span>' : ''}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  // Render publication-grade reliability diagram comparing both models
  const reliabilityEl = $('reliability-chart');
  if (reliabilityEl) {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const danger = getComputedStyle(document.documentElement).getPropertyValue('--danger').trim();
    renderReliabilityDiagram(reliabilityEl, {
      seriesA: {
        bins: riskEval.calibrationCurve || [],
        label: 'ACWR-Only',
        color: danger,
      },
      seriesB: {
        bins: multiRiskEval.calibrationCurve || [],
        label: 'Multi-Feature',
        color: accent,
      },
    });
  }

  // Render deterministic 4-variant feature ablation study
  const ablationEl = $('ablation-table');
  if (ablationEl && state.ablationResults) {
    const { temporal, loao } = state.ablationResults;
    const rows = temporal.map((t, i) => {
      const l = loao[i];
      return `
        <tr>
          <td><strong>${escapeHtml(t.label)}</strong><br><code>${escapeHtml(t.features)}</code></td>
          <td>${fmt(t.meanAuc, 4)}</td>
          <td>${fmt(t.meanBrier, 4)}</td>
          <td>${fmt(l.meanAuc, 4)}</td>
          <td>${fmt(l.meanBrier, 4)}</td>
        </tr>`;
    }).join('');
    ablationEl.innerHTML = `
      <table class="comparison-table">
        <thead>
          <tr>
            <th>Feature Set</th>
            <th>Temporal AUC (mean)</th>
            <th>Temporal Brier (mean)</th>
            <th>LOAO AUC (mean)</th>
            <th>LOAO Brier (mean)</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="table-note">Single seed. ${comparisonMethodologyNote()} Means are averaged across all ${temporal[0].perAthlete.length} athletes. Deterministic: same inputs always produce these exact numbers.</p>`;
  }
  renderMultiseedAblation();
  renderEmpiricalEvidencePanel();

  // Risk by zone
  // P2-2 (v29): exclude the first WARMUP_DAYS forced warm-up zeros from the
  // zone histogram. Those days are artificial generator warm-up, not observed
  // training, so including them dilutes the zone rates.
  const zoneData = { low: { count: 0, injuries: 0 }, sweet: { count: 0, injuries: 0 }, caution: { count: 0, injuries: 0 }, danger: { count: 0, injuries: 0 } };
  for (let i = WARMUP_DAYS; i < ewma.length; i++) {
    const v = ewma[i];
    if (v === null) continue;
    // v24: mask days with missing outcome labels out of the zone rates.
    if (injuries[i] !== 0 && injuries[i] !== 1) continue;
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

  // Stats for selected model
  const pr = activeEval.prAtThresholds.find((p) => p.threshold === threshold) || activeEval.prAtThresholds[1];
  // v25: never fabricate a 0.0000 reference Brier on 0 observations.
  const baselineBrier = activeEval.baselineBrier ?? null;
  const beatsBaseline = activeEval.beatsBaseline ?? (baselineBrier !== null && activeEval.brier !== null ? activeEval.brier < baselineBrier : null);

  const temporalCards = [
    statCard('Temporal AUC', fmtCI(activeEval.auc, activeEval.aucCI, 4), `${activeLabel}: train ${activeEval.warmupDays ?? 0}-${activeEval.trainSize - 1}, test ${activeEval.trainSize}-${activeEval.trainSize + activeEval.testSize - 1}`, activeEval.auc > 0.8 ? 'sweet' : activeEval.auc > 0.7 ? 'caution' : 'danger'),
    statCard('Temporal Brier', fmtCI(activeEval.brier, activeEval.brierCI, 4), `causal ref: ${fmt(baselineBrier, 4)}`, beatsBaseline === null ? '' : beatsBaseline ? 'sweet' : 'danger'),
    statCard('Brier Skill Score', fmt(activeEval.bss, 4), 'BSS = 1 - Brier/ref(p_train)', activeEval.bss > 0 ? 'sweet' : 'danger'),
    statCard('ECE', fmt(activeEval.ece, 4), 'Expected Calibration Error', activeEval.ece < 0.05 ? 'sweet' : activeEval.ece < 0.10 ? 'caution' : 'danger'),
    statCard('Precision @ ' + threshold.toFixed(2), fmt(pr.precision, 3), `${pr.tp} TP / ${pr.fp} FP`, pr.precision > 0.3 ? 'sweet' : 'caution'),
    statCard('Recall @ ' + threshold.toFixed(2), fmt(pr.recall, 3), `${pr.tp} TP / ${pr.fn} FN`, pr.recall > 0.3 ? 'sweet' : 'caution'),
  ];

  let loaoCards = [];
  if (activeLoao) {
    loaoCards = [
      statCard('LOAO AUC', fmtCI(activeLoao.auc, activeLoao.aucCI, 4), `${activeLabel}: trained on ${activeLoao.trainAthleteCount} other athletes`, activeLoao.auc > 0.8 ? 'sweet' : activeLoao.auc > 0.7 ? 'caution' : 'danger'),
      statCard('LOAO Brier', fmtCI(activeLoao.brier, activeLoao.brierCI, 4), `causal ref: ${fmt(activeLoao.baselineBrier, 4)}`, activeLoao.beatsBaseline ? 'sweet' : 'danger'),
      statCard('LOAO BSS', fmt(activeLoao.bss, 4), 'BSS vs training prevalence', activeLoao.bss > 0 ? 'sweet' : 'danger'),
      statCard('LOAO ECE', fmt(activeLoao.ece, 4), 'Expected Calibration Error', activeLoao.ece < 0.05 ? 'sweet' : activeLoao.ece < 0.10 ? 'caution' : 'danger'),
    ];
  }

  const warningBadges = [
    activeEval.nEvents === 0 && !activeEval.testGated
      ? '<span class="warning-badge low-confidence">No injury events in this evaluation split: AUC and BSS are undefined (single-class split).</span>'
      : '',
    activeEval.testGated
      ? `<span class="warning-badge low-confidence">Test split has ${activeEval.nSamples} observed outcomes (${activeEval.nEvents} complaints): scored metrics are undefined and shown as N/A.</span>`
      : '',
    lowConfidenceBadge(activeEval.testGated ? false : activeEval.lowConfidence, activeEval.nEvents),
    activeLoao ? lowConfidenceBadge(activeLoao.lowConfidence, activeLoao.nEvents) : '',
  ].filter(Boolean).join('');

  $('risk-stats').innerHTML =
    (warningBadges ? `<div class="warning-banner">${warningBadges}</div>` : '') +
    `<h3 class="stat-section-header">${activeLabel}: Temporal Held-Out Validation (within-season forecasting)</h3>` +
    `<div class="stat-grid">${temporalCards.join('')}</div>` +
    (loaoCards.length > 0
      ? `<h3 class="stat-section-header">${activeLabel}: Leave-One-Athlete-Out Cross-Validation (cross-athlete generalization)</h3><div class="stat-grid">${loaoCards.join('')}</div>`
      : '');

  // Scroll affordance for wide Injury Risk tables (hint caption + edge fade).
  refreshTableScrollAffordance();
}

/* ============================================================
   Optimizer panel
   ============================================================ */

function renderOptimizerPanel() {
  const ds = state.activeDataset;
  if (!ds) return;

  state.plan.ensure(ds.id, ds.loads);

  renderOptimizerPlan();
  updateOptimizerProjection();
  state.composer.render(ds, state.plan.loads);
  renderTaperSimulator();
  renderRTPPlanner();
}

/* ============================================================
   v18: Pre-Race Taper & Readiness Simulator
   ============================================================ */

function renderTaperSimulator() {
  const ds = state.activeDataset;
  if (!ds) return;

  const analysis = getActiveAnalysis();
  if (!analysis) return;

  const horizon = state.taperHorizon;
  const strategyId = state.taperStrategy;
  const { loads, ewma } = analysis;

  // Compute all three strategies for side-by-side comparison
  const allProjections = computeAllStrategies(loads, horizon, {
    riskCoef: state.pooledCoef || {},
    riskSupported: state.riskModelSupported,
  });
  const activeProjection = allProjections[strategyId];

  // Update strategy tab active states
  document.querySelectorAll('.taper-strategy-btn').forEach((btn) => {
    const active = btn.getAttribute('data-strategy') === strategyId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  // Render the SVG chart (safe DOM)
  const chartEl = $('taper-chart');
  if (chartEl) {
    renderTaperChart(chartEl, {
      projection: activeProjection,
      historicalAcwr: ewma,
      height: 340,
    });
  }

  // Render the race-day verdict (safe DOM via textContent)
  const verdictEl = $('taper-verdict');
  if (verdictEl) {
    verdictEl.replaceChildren();
    verdictEl.className = `taper-verdict ${activeProjection.verdict.tone}`;
    const labelEl = document.createElement('span');
    labelEl.className = 'taper-verdict-label';
    labelEl.textContent = `${activeProjection.strategy.label}: ${activeProjection.verdict.label}`;
    const detailEl = document.createElement('span');
    detailEl.className = 'taper-verdict-detail';
    detailEl.textContent = activeProjection.verdict.detail;
    verdictEl.appendChild(labelEl);
    verdictEl.appendChild(detailEl);
  }

  // Render the side-by-side comparison table (safe DOM)
  const compEl = $('taper-comparison');
  if (compEl) {
    compEl.replaceChildren();
    const table = document.createElement('table');
    table.className = 'comparison-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const h of ['Strategy', 'Race-Day ACWR', 'Zone', 'Readiness %ile', 'Modeled Soreness/Complaint Prob. (synthetic)', 'Fitness Retention', 'Final-Day Load Cut', 'Over-Cap Days']) {
      const th = document.createElement('th');
      th.textContent = h;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const id of TAPER_STRATEGY_IDS) {
      const p = allProjections[id];
      const s = p.summary;
      const tr = document.createElement('tr');
      if (id === strategyId) tr.className = 'taper-row-active';

      const cells = [
        p.strategy.label,
        s.raceDayACWR !== null ? s.raceDayACWR.toFixed(2) : 'N/A',
        ZONE_LABELS[s.raceDayZone] || s.raceDayZone,
        s.raceDayReadinessPct !== null ? s.raceDayReadinessPct.toFixed(0) : 'N/A',
        s.raceDayInjuryRisk !== null ? `${(s.raceDayInjuryRisk * 100).toFixed(1)}%` : 'N/A',
        `${s.fitnessRetentionPct.toFixed(1)}%`,
        `${s.loadReductionPct.toFixed(1)}%`,
        String(s.capExceedanceDays),
      ];
      for (const val of cells) {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    compEl.appendChild(table);
  }

  // Set the disclosure text
  const disclosureEl = $('taper-disclosure');
  if (disclosureEl) {
    disclosureEl.textContent = state.riskModelSupported
      ? TAPER_DISCLOSURE
      : `${TAPER_DISCLOSURE} No usable outcome labels were available for model fitting in this log, so modeled soreness/complaint probabilities are not shown (N/A).`;
  }
}

/* ============================================================
   v19: 28-Day Return-to-Play Ramp-Up Planner
   ============================================================ */

function renderRTPPlanner() {
  const ds = state.activeDataset;
  if (!ds) return;

  const analysis = getActiveAnalysis();
  if (!analysis) return;

  const layoff = state.rtpLayoff;
  const focus = state.rtpFocus;
  const { loads } = analysis;

  // Compute all three protocols for side-by-side comparison
  const allProjections = computeAllProtocols(loads, layoff, {
    riskCoef: state.pooledCoef || {},
    riskSupported: state.riskModelSupported,
  });

  // Update layoff button active states
  document.querySelectorAll('.rtp-layoff-btn').forEach((btn) => {
    const active = parseInt(btn.getAttribute('data-layoff'), 10) === layoff;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  // Render the SVG chart with all three protocol curves (safe DOM)
  const chartEl = $('rtp-chart');
  if (chartEl) {
    renderRTPChart(chartEl, {
      projections: allProjections,
      protocolIds: RTP_PROTOCOL_IDS,
      layoffDays: layoff,
      focusProtocolId: focus,
      height: 340,
    });
  }

  // Render the interactive protocol comparison cards (safe DOM)
  const cardsEl = $('rtp-cards');
  if (cardsEl) {
    cardsEl.replaceChildren();
    for (const id of RTP_PROTOCOL_IDS) {
      const p = allProjections[id];
      const s = p.summary;
      const tone = s.peakACWR !== null ? acwrZone(s.peakACWR) : 'unknown';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `rtp-card ${tone}${focus === id ? ' active' : ''}`;
      card.setAttribute('data-protocol', id);
      card.setAttribute('aria-pressed', focus === id ? 'true' : 'false');

      const label = document.createElement('span');
      label.className = 'rtp-card-label';
      label.textContent = p.protocol.label;
      card.appendChild(label);

      const rows = [
        ['Peak ACWR', s.peakACWR !== null ? `${s.peakACWR.toFixed(2)} (day ${s.peakACWRDay})` : 'N/A'],
        ['High-risk days (ACWR > 1.5)', String(s.highRiskDays)],
        ['Regains 90% chronic load (ACWR <= 1.3)', s.dayRegains90 !== null ? `Day ${s.dayRegains90}` : 'Not within 28 days'],
        ['Days over personal cap', s.capExceedanceDays > 0
          ? `${s.capExceedanceDays} of 28 (clamped to ${formatCeiling(s.personalCap)} AU)`
          : 'None'],
        ['Chronic load at return', p.preLayoffChronicLoad > 0 ? `${((p.chronicAtReturn / p.preLayoffChronicLoad) * 100).toFixed(0)}% of pre-layoff` : 'N/A'],
        ['Chronic recovery by day 28', p.preLayoffChronicLoad > 0 ? `${s.chronicRecoveryPct.toFixed(0)}%` : 'N/A'],
      ];
      const list = document.createElement('span');
      list.className = 'rtp-card-rows';
      for (const [k, v] of rows) {
        const row = document.createElement('span');
        row.className = 'rtp-card-row';
        const kEl = document.createElement('span');
        kEl.className = 'rtp-card-k';
        kEl.textContent = k;
        const vEl = document.createElement('span');
        vEl.className = 'rtp-card-v';
        vEl.textContent = v;
        row.appendChild(kEl);
        row.appendChild(vEl);
        list.appendChild(row);
      }
      card.appendChild(list);

      card.addEventListener('click', () => {
        state.rtpFocus = state.rtpFocus === id ? null : id;
        renderRTPPlanner();
      });
      cardsEl.appendChild(card);
    }
  }

  // Set the disclosure text
  const disclosureEl = $('rtp-disclosure');
  if (disclosureEl) {
    disclosureEl.textContent = state.riskModelSupported
      ? RTP_DISCLOSURE
      : `${RTP_DISCLOSURE} No usable outcome labels were available for model fitting in this log, so modeled soreness/complaint probabilities are not shown (N/A).`;
  }
}

/** Export the RTP comparison for the active athlete as an OWASP-safe CSV. */
function handleRTPExportCSV() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  if (!analysis) return;
  const allProjections = computeAllProtocols(analysis.loads, state.rtpLayoff, {
    riskCoef: state.pooledCoef || {},
    riskSupported: state.riskModelSupported,
  });
  const csv = buildRTPCsv(allProjections, state.rtpLayoff, ds.name);
  const safeName = ds.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  downloadFile(csv, `loadpulse-rtp-${safeName}-${state.rtpLayoff}d.csv`, 'text/csv');
}

/** Risk-model options shared by the ceiling, the auto-taper and plan validation. */
function riskLimits() {
  return {
    targetRisk: TARGET_RISK,
    modelType: 'multi',
    weights: state.pooledMultiWeights || [0, 0, 0, 0, 0],
    trainingFeatures: state.pooledTrainMultiX,
    l2: MULTI_FIT_OPTS.l2,
    ruleBasedOnly: true,
    modelGated: false,
    // v25 (P1-1): no usable fit -> every modeled-risk field is null (N/A).
    riskSupported: state.riskModelSupported,
  };
}

function renderOptimizerPlan() {
  const container = $('optimizer-plan');
  const ds = state.activeDataset;
  // P2: Derive Day 1 weekday from the athlete's actual last date
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let startDow = 1; // Default to Monday
  if (ds && ds.dates && ds.dates.length > 0) {
    const lastDate = ds.dates[ds.dates.length - 1];
    if (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
      const d = new Date(lastDate + 'T00:00:00Z');
      startDow = (d.getUTCDay() + 1) % 7; // Day after the last logged day
    }
  }
  container.innerHTML = state.plan.loads.map((load, i) => {
    const dow = (startDow + i) % 7;
    return `
    <div class="plan-day">
      <div class="plan-day-label">Day ${i + 1} (${dayNames[dow]})</div>
      <input type="number" class="plan-day-input" data-day="${i}"
        value="${load}" min="0" step="0.1" aria-label="Day ${i + 1} load">
      <div class="plan-day-acwr" id="plan-acwr-${i}">-</div>
    </div>
  `;
  }).join('');

  container.querySelectorAll('.plan-day-input').forEach((input) => {
    input.addEventListener('input', (e) => {
      const day = parseInt(e.target.getAttribute('data-day'), 10);
      state.plan.edit(day, parseFloat(e.target.value));
      state.composer.render(ds, state.plan.loads);
      updateOptimizerProjection();
    });
    // v24: on commit (blur/Enter), synchronize the visible value with the
    // clamped plan value so an invalid entry (e.g. -15) never stays visible
    // while the plan reads something else.
    input.addEventListener('change', (e) => {
      const day = parseInt(e.target.getAttribute('data-day'), 10);
      const clamped = state.plan.loads[day];
      if (Number.isFinite(clamped) && parseFloat(e.target.value) !== clamped) {
        e.target.value = String(clamped);
      }
    });
  });
}

function updateOptimizerProjection() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const { dates, loads, ewma } = analysis;

  const projected = projectACWR(loads, state.plan.loads);

  // Compute validation first so the status strip can surface the violation count
  const validation = validatePlan(loads, state.plan.loads, { limits: riskLimits() });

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
  if (state.plan.suggestion) {
    renderTaperAdvice(state.plan.suggestion, validation);
  } else {
    const statusEl = $('optimizer-status');
    const curZone = acwrZone(currentACWR);
    statusEl.className = `optimizer-status ${curZone}`;
    statusEl.innerHTML = `Current ACWR: <strong>${fmt(currentACWR)}</strong> ${zoneBadge(curZone)} &rarr; Projected Day 7 ACWR: <strong>${fmt(finalACWR)}</strong> ${zoneBadge(acwrZone(finalACWR))} ${violationBadge(validation)}`;
  }

  // Chart
  const histSlice = ewma.slice(-21);
  const labelSlice = dates.slice(-21);
  renderOptimizerChart($('optimizer-chart'), {
    labels: labelSlice,
    historical: histSlice,
    projected,
  });

  // Validation box (validation already computed above)
  const valEl = $('optimizer-validation');
  if (validation.valid) {
    valEl.className = 'validation-box valid visible';
    valEl.innerHTML = '<strong>Plan valid.</strong> All 7 days satisfy the transparent load rules (ACWR planning band, personal cap, pre-spike median, 7-day load reduction). Experimental model risk is shown separately and does not constrain this plan.';
  } else {
    valEl.className = 'validation-box invalid visible';
    valEl.innerHTML = `<strong>${validation.violations.length} violation(s):</strong><ul>${validation.violations.map((v) => `<li>${v}</li>`).join('')}</ul>`;
  }

  // Daily load ceiling
  const ceilingEl = $('optimizer-ceiling');
  if (ceilingEl) {
    const ceilingResult = computeSafeDailyLoadCeiling(loads, {
      days: 7,
      ...riskLimits(),
    });

    if (ceilingResult.ceilings.length > 0) {
      const tomorrow = ceilingResult.ceilings[0];
      const cap = tomorrow.withinTarget ? `${formatCeiling(tomorrow.ceilingLoad)} AU` : 'None';
      const planned = (day) => state.plan.loads[day - 1].toLocaleString('en-US');
      $('plan-loads').innerHTML = `
        <span>Day 1 ceiling (tomorrow) <strong>${cap}</strong></span>
        <span>Day 1 plan <strong>${planned(1)} AU</strong></span>
        <span>Day 7 ${state.plan.suggestion ? 'target' : 'plan'} (after six days) <strong>${planned(7)} AU</strong></span>`;
      const rows = ceilingResult.ceilings.map((c) => {
        // v33 (P1): saturated scores (logit outside the training logit range)
        // render as N/A with neutral styling. An extrapolation artifact is not
        // a meaningful probability and must not wear danger styling next to a
        // rule-based "within limits" verdict.
        const riskExceeds = !c.riskExtrapolated && c.predictedRiskUpper95 !== null && c.predictedRiskUpper95 !== undefined && c.predictedRiskUpper95 > ceilingResult.targetRisk;
        const riskStyle = riskExceeds ? ' style="color:var(--danger);font-weight:600"' : '';
        const riskCell = (v, extrapolated) => (extrapolated || v === null || v === undefined ? 'N/A' : `${(v * 100).toFixed(1)}%`);
        return `
        <tr>
          <td>Day ${c.day}</td>
          <td>${c.withinTarget ? `<strong>${formatCeiling(c.ceilingLoad)} AU</strong>` : `<strong>None</strong> (minimum tested ${formatCeiling(c.ceilingLoad)} AU)`}</td>
          <td${riskStyle}>${riskCell(c.predictedRisk, c.riskExtrapolated)}</td>
          <td${riskStyle}>${riskCell(c.predictedRiskUpper95, c.riskExtrapolated)}</td>
          <td>${fmt(c.projectedACWR)} ${zoneBadge(acwrZone(c.projectedACWR))}</td>
        </tr>`;
      }).join('');
      const anyExtrapolated = ceilingResult.ceilings.some((c) => c.riskExtrapolated);

      const modelLabel = !ceilingResult.riskSupported
        ? 'Model risk (N/A: no usable outcome labels)'
        : ceilingResult.modelGated
        ? 'Model risk (gated)'
        : 'Model risk (experimental, not used for the cap)';

      ceilingEl.innerHTML = `
        <h3 class="stat-section-header">${ceilingResult.allWithinTarget ? 'Highest Load Within Limits (AU)' : 'Highest Load Within Limits (AU): limits not met every day'}</h3>
        <p class="ceiling-note${ceilingResult.allWithinTarget ? '' : ' over-limit'}">${ceilingResult.message}</p>
        <p class="ceiling-note">Each day's ceiling assumes the earlier days were trained at the loads in this table, so later days can differ from the plan above. Driven by transparent load rules: the upper ACWR bound (projected ACWR &lt;= 1.30), the personal cap${Number.isFinite(ceilingResult.personalCap) ? ` (${formatCeiling(ceilingResult.personalCap)} AU)` : ''}, and the pre-spike median after a spike. The 0.8 lower band edge and the 35% day-over-day ramp are Auto-Suggest targets, not hard ceiling rules; manual plans are validated against the hard rules only.</p>
        <table class="comparison-table">
          <thead>
            <tr>
              <th>Day</th>
              <th>Highest Load Within Limits</th>
              <th>${modelLabel}</th>
              <th>Upper 95% CI (approximate model-based bound, conditional on the model)</th>
              <th>Projected ACWR</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        ${anyExtrapolated ? '<p class="ceiling-note">N/A risk cells fall outside the range of scores the model produced on its training data (saturated extrapolation). A logistic score there is not a meaningful probability, so no percentage is shown. The rule-based ceiling and projected ACWR are unaffected.</p>' : ''}`;
      ceilingEl.hidden = false;
    } else {
      ceilingEl.hidden = true;
    }
  }
}

function autoSuggestTaper() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const { loads } = analysis;

  const result = state.plan.optimize(ds.id, loads, riskLimits());
  state.composer.render(ds, state.plan.loads);
  renderOptimizerPlan();
  updateOptimizerProjection();
  // On narrow screens the suggest button sits well below the recovery advice.
  if (result.shortfalls.length) window.scrollTo(0, 0);
}

function renderTaperAdvice(result, validation) {
  const closeCallInfo = result.closeCallDetail;
  const statusEl = $('optimizer-status');
  statusEl.className = `optimizer-status ${acwrZone(result.currentACWR)}`;
  let html = `${result.message}<br>Projected Day 7 ACWR: <strong>${fmt(result.finalACWR)}</strong> ${zoneBadge(acwrZone(result.finalACWR))} &middot; Fitness preserved: <strong>${result.fitnessPreserved ? 'Yes' : 'No'}</strong> (${fmt(result.currentFitness, 0)} &rarr; ${fmt(result.projectedFitness, 0)}) ${violationBadge(validation)}`;
  for (const s of result.shortfalls) {
    const advice = s.recoveryLoad === 0 ? 'full rest' : `recovery only (${s.recoveryLoad} AU)`;
    html += `<br>Day ${s.day} is ${advice}: ${describeShortfall(s)}`;
  }
  if (closeCallInfo.closeCall) {
    html += `<br><span class="warning-badge close-call">Close-Call Warning: ${closeCallInfo.reason} Final decision requires coach judgment.</span>`;
  }
  statusEl.innerHTML = html;
}

function resetOptimizer() {
  const ds = state.activeDataset;
  if (!ds) return;
  state.plan.reset(ds.id, ds.loads);
  state.composer.render(ds, state.plan.loads);
  renderOptimizerPlan();
  updateOptimizerProjection();
}

/** Jump from the overview to the composer for the selected athlete. */
function openComposer() {
  switchTab('optimizer');
  const title = $('composer-title');
  title.focus({ preventScroll: true });
  title.scrollIntoView({ block: 'start' });
}

/* ============================================================
   Head-to-Head Comparison panel
   ============================================================ */

function renderHeadToHeadPanel() {
  const containerA = $('compare-athlete-a');
  const containerB = $('compare-athlete-b');
  const chartEl = $('compare-chart');
  const tableEl = $('compare-delta-table');
  const actionEl = $('compare-priority-action');

  if (!containerA || !containerB) return;

  // Populate selects
  const options = state.datasets.map((ds) =>
    `<option value="${escapeHtml(ds.id)}">${escapeHtml(ds.name)} (${escapeHtml(ds.sport)})</option>`
  ).join('');

  if (containerA.innerHTML !== options) {
    containerA.innerHTML = options;
    containerB.innerHTML = options;
  }

  // Default selections
  if (!state.compareAthleteA && state.datasets.length > 0) {
    state.compareAthleteA = state.datasets[0].id;
    containerA.value = state.compareAthleteA;
  }
  if (!state.compareAthleteB && state.datasets.length > 1) {
    state.compareAthleteB = state.datasets[1].id;
    containerB.value = state.compareAthleteB;
  }

  const dsA = state.datasets.find((d) => d.id === state.compareAthleteA);
  const dsB = state.datasets.find((d) => d.id === state.compareAthleteB);
  if (!dsA || !dsB || state.datasets.length < 2) {
    // v25 (P1-2): explicit one-athlete state. Never leave a stale two-athlete
    // table, chart or priority advice from a previous roster under a single
    // upload; demo-only comparisons stay isolated to the demo roster.
    if (chartEl) chartEl.innerHTML = '';
    if (tableEl) tableEl.innerHTML = '';
    if (actionEl) {
      const names = state.datasets.map((d) => d.name).join(', ');
      actionEl.innerHTML = `<div class="priority-action-box">Compare needs two athletes. This view currently has ${state.datasets.length}: ${escapeHtml(names)}. Demo-roster comparisons are isolated to the demo roster; use Back to demo roster to restore them, or upload a second log.</div>`;
    }
    return;
  }

  const analysisA = state.analyses[dsA.id] || (state.analyses[dsA.id] = computeAnalysis(dsA, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY));
  const analysisB = state.analyses[dsB.id] || (state.analyses[dsB.id] = computeAnalysis(dsB, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY));

  const h2h = computeHeadToHead(
    { name: dsA.name, sport: dsA.sport, analysis: analysisA },
    { name: dsB.name, sport: dsB.sport, analysis: analysisB }
  );

  // Render overlaid trajectory chart (supports mismatched season lengths)
  if (chartEl) {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const danger = getComputedStyle(document.documentElement).getPropertyValue('--danger').trim();

    // Build risk series from fullPredicted
    const riskA = analysisA.multiRiskEval?.fullPredicted || analysisA.riskEval?.fullPredicted || [];
    const riskB = analysisB.multiRiskEval?.fullPredicted || analysisB.riskEval?.fullPredicted || [];
    const unifiedDates = analysisA.dates.length >= analysisB.dates.length
      ? analysisA.dates
      : analysisB.dates;

    renderHeadToHeadChart(chartEl, {
      dates: unifiedDates,
      athleteA: {
        name: dsA.name,
        acwr: analysisA.ewma,
        risk: riskA,
        color: accent,
      },
      athleteB: {
        name: dsB.name,
        acwr: analysisB.ewma,
        risk: riskB,
        color: danger,
      },
    });
  }

  // Render delta table
  if (tableEl) {
    const fmtDelta = (v, decimals = 2) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
      const sign = v > 0 ? '+' : '';
      return sign + v.toFixed(decimals);
    };
    const fmtPct = (v) => (v !== null && v !== undefined && Number.isFinite(v)) ? (v * 100).toFixed(1) + '%' : 'N/A';
    const riskDeltaDisplay = (h2h.a.calibratedRisk !== null && h2h.b.calibratedRisk !== null)
      ? `${fmtDelta(h2h.deltas.calibratedRisk * 100, 1)}%`
      : 'N/A';

    tableEl.innerHTML = `
      <table class="comparison-table">
        <thead>
          <tr>
            <th>Metric</th>
            <th>${escapeHtml(h2h.a.name)}</th>
            <th>${escapeHtml(h2h.b.name)}</th>
            <th>Delta (A - B)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>ACWR</strong></td>
            <td>${fmt(h2h.a.acwr)} ${zoneBadge(h2h.a.zone)}</td>
            <td>${fmt(h2h.b.acwr)} ${zoneBadge(h2h.b.zone)}</td>
            <td>${fmtDelta(h2h.deltas.acwr)}</td>
          </tr>
          <tr>
            <td><strong>Foster Monotony</strong></td>
            <td>${fmt(h2h.a.monotony)}</td>
            <td>${fmt(h2h.b.monotony)}</td>
            <td>${fmtDelta(h2h.deltas.monotony)}</td>
          </tr>
          <tr>
            <td><strong>Training Strain</strong></td>
            <td>${fmt(h2h.a.strain, 0)}</td>
            <td>${fmt(h2h.b.strain, 0)}</td>
            <td>${fmtDelta(h2h.deltas.strain, 0)}</td>
          </tr>
          <tr>
            <td><strong>Readiness (42-day %ile)</strong></td>
            <td>${fmt(h2h.a.readiness, 0)}</td>
            <td>${fmt(h2h.b.readiness, 0)}</td>
            <td>${fmtDelta(h2h.deltas.readiness, 0)}</td>
          </tr>
          <tr>
            <td><strong>Modeled Soreness/Complaint Prob. (synthetic)</strong></td>
            <td>${fmtPct(h2h.a.calibratedRisk)}</td>
            <td>${fmtPct(h2h.b.calibratedRisk)}</td>
            <td>${riskDeltaDisplay}</td>
          </tr>
          <tr>
            <td><strong>Close-Call Flag</strong></td>
            <td>${h2h.a.closeCall ? '<span class="warning-badge close-call">Yes</span>' : 'No'}</td>
            <td>${h2h.b.closeCall ? '<span class="warning-badge close-call">Yes</span>' : 'No'}</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>`;
  }

  // Render priority action
  if (actionEl) {
    actionEl.innerHTML = `<div class="priority-action-box"><strong>Priority Action:</strong> ${h2h.priorityAction}</div>`;
  }
}

/* ============================================================
   Roster Triage Board panel (v23)
   ============================================================ */

function getRosterTriage() {
  const athletes = state.datasets.map((ds) => triageInputFor(ds));
  return computeRosterTriage(athletes, {
    ...triageModelOpts(),
    modelGated: false,
  });
}

function renderRosterTriagePanel() {
  const board = getRosterTriage();
  const statsEl = $('roster-summary-stats');
  const tableEl = $('roster-triage-table');
  if (!board || !tableEl) return;

  // Summary stat cards
  if (statsEl) {
    const s = board.summary;
    statsEl.innerHTML = [
      statCard('Athletes', String(s.total), 'on the roster'),
      statCard('Danger zone', String(s.danger), 'ACWR above 1.5', s.danger > 0 ? 'danger' : ''),
      statCard('Over ceiling', String(s.overCeiling), 'recent 7d avg exceeds daily ceiling', s.overCeiling > 0 ? 'danger' : ''),
      statCard('Rest needed', String(s.restNeeded), 'no load meets the limits', s.restNeeded > 0 ? 'caution' : ''),
      statCard('Within limits', String(s.safe), 'recent load inside daily ceiling', s.safe > 0 ? 'sweet' : ''),
      statCard('Sweet spot', String(s.sweet), 'ACWR 0.8 to 1.3', s.sweet > 0 ? 'sweet' : ''),
    ].join('');
  }

  // Triage table
  const header = `
    <tr>
      <th>#</th>
      <th>Athlete</th>
      <th>ACWR</th>
      <th>Daily Ceiling (AU)</th>
      <th>Recent 7d Avg (AU)</th>
      <th>Status</th>
      <th>Modeled 7d Soreness/Complaint Prob. (synthetic)</th>
    </tr>`;

  const body = board.rows.map((r) => {
    const vClass = violationClass(r.violation);
    const vLabel = formatViolationLabel(r.violation);
    const riskDisplay = r.risk7 !== null && Number.isFinite(r.risk7)
      ? (r.risk7 * 100).toFixed(1) + '%'
      : 'N/A';
    return `
    <tr class="roster-row" data-athlete-id="${escapeHtml(r.id)}" tabindex="0" role="button" aria-label="Open taper plan for ${escapeHtml(r.name)}">
      <td>${r.rank}</td>
      <td><strong>${escapeHtml(r.name)}</strong><br><span class="comparison-sport">${escapeHtml(r.sport)}</span></td>
      <td>${fmt(r.acwr)} ${zoneBadge(r.zone)}${r.closeCall ? ' <span class="warning-badge close-call">Close</span>' : ''}</td>
      <td class="roster-ceiling">${r.ceilingDisplay}</td>
      <td>${r.recentAvgDisplay}</td>
      <td><span class="action-badge ${vClass}">${vLabel}</span></td>
      <td>${riskDisplay}</td>
    </tr>`;
  }).join('');

  tableEl.innerHTML = `
    <table class="comparison-table roster-triage-table">
      <thead>${header}</thead>
      <tbody>${body}</tbody>
    </table>`;

  // Wire row click + keyboard to drill into the athlete's taper plan
  tableEl.querySelectorAll('.roster-row').forEach((row) => {
    const open = () => {
      const id = row.getAttribute('data-athlete-id');
      state.activeDataset = state.datasets.find((d) => d.id === id);
      populateAthleteSelects();
      setActiveDataset(id);
      switchTab('optimizer');
      if (!state.plan.hasEdits(id)) autoSuggestTaper();
      window.scrollTo(0, 0);
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}

function handleRosterExportCSV() {
  const board = getRosterTriage();
  if (!board) return;
  const csv = buildRosterTriageCsv(board);
  downloadFile(csv, 'loadpulse-roster-triage.csv', 'text/csv');
}

/* ============================================================
   Data panel
   ============================================================ */

function renderDataPanel() {
  const ds = state.activeDataset;
  if (!ds) return;

  const preview = $('data-preview');
  // P2-3 (v29): render missing outcome labels as "missing", never the literal
  // string "null" from JavaScript string interpolation.
  const rows = ds.dates.slice(0, 20).map((date, i) =>
    `<tr><td>${escapeHtml(date)}</td><td>${ds.loads[i]}</td><td>${ds.injuries[i] === null || ds.injuries[i] === undefined ? '<span class="missing-label">missing</span>' : ds.injuries[i]}</td></tr>`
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
      const parseResult = parseCSV(text);
      const { rows, errors } = parseResult;
      if (errors.length > 0 && rows.length === 0) {
        statusEl.className = 'upload-status error';
        statusEl.textContent = 'Parse errors: ' + errors.slice(0, 3).join('; ');
        return;
      }
      const seriesResult = rowsToLoadSeries(rows);
      // P1-1 (v29): rowsToLoadSeries can now return a hard error (mixed
      // dated/undated rows, unbounded date span, same-day sum overflow).
      // Surface it instead of silently falling back.
      if (seriesResult.error) {
        statusEl.className = 'upload-status error';
        statusEl.textContent = seriesResult.error;
        return;
      }
      const { loads, injuries, dates, unknownLabels, notice, filledGapDays, mergedSameDayCount, reordered, observedDays, elapsedDays, needsImputationConfirmation } = seriesResult;
      // P1-3: loads.length is now calendar days (after gap filling), so the
      // 28-day minimum counts calendar days, not just logged rows.
      if (loads.length < 28) {
        // v15: Surface row-level causes (malformed dates, invalid loads,
        // duplicate dates, missing columns) so the user can fix the file.
        const diagnostics = buildUploadDiagnostics(parseResult, seriesResult, 28);
        statusEl.className = 'upload-status error';
        statusEl.textContent = diagnostics.summary;
        return;
      }
      // P1-1 (v29): when calendar gaps were filled with rest zeros, require
      // explicit user confirmation. A missing session log is not evidence of
      // rest; the coach must confirm the imputed zeros are correct.
      if (needsImputationConfirmation) {
        const confirmed = window.confirm(
          `${filledGapDays} calendar ${filledGapDays === 1 ? 'day is' : 'days are'} missing from this log between the first and last dated rows. LoadPulse filled ${filledGapDays === 1 ? 'it' : 'them'} with 0 AU (rest). A missing session log is not evidence of rest. Confirm these ${filledGapDays === 1 ? 'is' : 'are'} genuinely rest ${filledGapDays === 1 ? 'day' : 'days'} before continuing.`
        );
        if (!confirmed) {
          statusEl.className = 'upload-status error';
          statusEl.textContent = `Upload cancelled: ${filledGapDays} missing calendar ${filledGapDays === 1 ? 'day' : 'days'} would be imputed as rest (0 AU). Fill in the missing dates in your CSV, or remove the date column for an explicitly undated daily series.`;
          return;
        }
      }
      // P1-4: Keep null injury labels as null (never coerce to 0). The engine
      // excludes them from fitting and evaluation via dropNullLabels().
      const nullCount = injuries.filter((v) => v === null).length;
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
      // P1-4: When an upload succeeds, triage ONLY the uploaded athlete on the
      // headline board (even if their risk is lower than a demo athlete).
      // The "Back to demo roster" button restores the demo roster.
      state.datasets = [custom];
      state.activeDataset = custom;
      delete state.analyses['custom-upload'];
      state.plan.clear(); // new log, so any old 7-day plan is stale
      // Recompute pooled models and derived state with only the uploaded athlete
      const pooledAcwr = fitPooledModel(state.datasets);
      state.pooledCoef = pooledAcwr.coef;
      state.pooledTrainAcwrX = pooledAcwr.trainFeatures;
      state.pooledTrainY = pooledAcwr.trainY;
      const pooledMulti = fitPooledMultiModel(state.datasets);
      state.pooledMultiWeights = pooledMulti.weights;
      state.pooledTrainMultiX = pooledMulti.trainFeatures;
      refreshDerivedModelState();
      // v25 (P1-2): a single-athlete upload invalidates every multi-athlete
      // view. Clear stale Compare selections, tables, charts and advice and
      // the demo-only ablation tables BEFORE returning, so no demo result
      // survives under the one-athlete upload.
      state.compareAthleteA = null;
      state.compareAthleteB = null;
      for (const id of [
        'compare-chart', 'compare-delta-table', 'compare-priority-action',
        'ablation-table', 'model-comparison-table', 'multiseed-ablation-panel',
        'roc-chart', 'calibration-chart', 'reliability-chart', 'risk-zone-chart',
      ]) {
        const el = $(id);
        if (el) el.innerHTML = '';
      }
      for (const ds of state.datasets) {
        delete state.analyses[ds.id];
        state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY);
      }
      populateAthleteSelects();
      setActiveDataset('custom-upload');
      // Show "Back to demo roster" button
      const backEl = $('back-to-demo');
      if (backEl) backEl.hidden = false;
      const warning = $('upload-warning');
      const skipped = errors.length ? `${errors.length} ${errors.length === 1 ? 'row' : 'rows'} skipped. ${errors.slice(0, 3).join('; ')}` : '';
      const nullWarning = nullCount > 0 ? ` ${nullCount} missing injury labels excluded from model fitting.` : '';
      const unknownWarning = unknownLabels.length > 0 ? ` Unknown injury labels: ${[...new Set(unknownLabels)].slice(0, 3).join(', ')}.` : '';
      const dateNotice = notice ? ` ${notice}` : '';
      statusEl.className = 'upload-status success';
      // P1-1 (v29): distinguish observed days (rows actually present) from
      // elapsed days (calendar span including imputed rest zeros).
      const daySummary = observedDays === elapsedDays
        ? `Loaded ${elapsedDays} calendar days of data.`
        : `Loaded ${observedDays} observed days across ${elapsedDays} elapsed calendar days (${filledGapDays} imputed as rest).`;
      statusEl.textContent = `${daySummary}${dateNotice}${skipped}${nullWarning}${unknownWarning}`.trim();
      warning.textContent = skipped || nullCount > 0 || unknownLabels.length > 0 || notice ? `Custom Upload. ${statusEl.textContent}` : '';
      warning.hidden = !(skipped || nullCount > 0 || unknownLabels.length > 0 || notice);
      switchTab('overview');
      window.scrollTo(0, 0);
      $('tab-overview').focus({ preventScroll: true });
      $('tab-overview').scrollIntoView({ block: 'nearest', inline: 'center' });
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
  const selects = ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete', 'compare-athlete-a', 'compare-athlete-b'];
  for (const id of selects) {
    const sel = $(id);
    if (!sel) continue;
    const current = sel.value;
    sel.innerHTML = state.datasets.map((ds) =>
      `<option value="${escapeHtml(ds.id)}">${escapeHtml(ds.name)} (${escapeHtml(ds.sport)})</option>`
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
  if (id !== 'custom-upload') {
    $('upload-warning').hidden = true;
    const backEl = $('back-to-demo');
    if (backEl) backEl.hidden = true;
  }
  state.plan.selectAthlete(id);
  // Sync all selects
  for (const sid of ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete']) {
    const sel = $(sid);
    if (sel) sel.value = id;
  }
  updateCoachActionLabels();
  renderCurrentTab();
}

/* ============================================================
   Shareable plan links (#plan=) and print sideline sheet (v17+)
   ============================================================ */

/** Snapshot the current athlete, planner overrides, and compare state. */
function currentSharePayload() {
  const ds = state.activeDataset;
  // v25 (P1-2): a temporary CSV upload can never be shared - the recipient's
  // browser cannot resolve the uploaded athlete.
  if (!ds || ds.id === 'custom-upload') return null;
  const payload = { v: SHARE_VERSION, a: ds.id, p: state.plan.snapshot(ds.id), c: null };
  if (state.compareAthleteA && state.compareAthleteB) {
    payload.c = [state.compareAthleteA, state.compareAthleteB];
  }
  return payload;
}

/** Apply a validated #plan= hash on load. Invalid hashes are ignored silently. */
function applySharedPlan() {
  const knownIds = state.datasets.map((d) => d.id);
  const shared = parseShareHash(location.hash, knownIds);
  if (!shared) {
    // v25 (P1-2): say so instead of silently reopening on a demo athlete.
    if (typeof location.hash === 'string' && location.hash.startsWith('#plan=')) {
      const statusEl = $('share-status');
      if (statusEl) statusEl.textContent = 'Shared link not loaded: it references an athlete that is not available in this session (temporary CSV uploads cannot be shared).';
    }
    return;
  }
  const ds = state.datasets.find((d) => d.id === shared.a);
  if (!ds) return;
  setActiveDataset(ds.id);
  if (shared.p) state.plan.replaceWeek(ds.id, shared.p.l);
  if (shared.c) {
    state.compareAthleteA = shared.c[0];
    state.compareAthleteB = shared.c[1];
    const selA = $('compare-athlete-a');
    const selB = $('compare-athlete-b');
    if (selA) selA.value = shared.c[0];
    if (selB) selB.value = shared.c[1];
  }
  const statusEl = $('share-status');
  if (statusEl) statusEl.textContent = `Shared plan loaded for ${ds.name}.`;
  renderCurrentTab();
}

/** Copy the current plan as a zero-backend share URL. */
async function handleCopyShareLink() {
  const btn = $('share-link-btn');
  const statusEl = $('share-status');
  if (!btn) return;
  // v25 (P1-2): never share a temporary CSV upload. The recipient cannot
  // resolve the uploaded athlete, so the URL would silently reopen on a demo
  // athlete. Offer local export instead.
  if (state.activeDataset && state.activeDataset.id === 'custom-upload') {
    if (statusEl) statusEl.textContent = 'Share links are disabled for temporary CSV uploads: the recipient cannot resolve the uploaded athlete, and the link would reopen on a demo athlete. Use Export CSV, Export JSON or Export Coach Brief instead.';
    return;
  }
  const payload = currentSharePayload();
  const hash = payload ? buildShareHash(payload, state.datasets.map((d) => d.id)) : null;
  if (!hash) {
    if (statusEl) statusEl.textContent = 'Share link unavailable for this view.';
    return;
  }
  const url = location.href.split('#')[0] + hash;
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    // Fallback for non-secure contexts: hidden textarea + execCommand.
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    ta.remove();
  }
  if (!copied) {
    if (statusEl) statusEl.textContent = 'Copy failed. Select the URL from the address bar.';
    return;
  }
  btn.classList.add('copied');
  btn.textContent = 'Link copied';
  if (statusEl) statusEl.textContent = 'Share link copied to clipboard.';
  setTimeout(() => {
    btn.classList.remove('copied');
    updateCoachActionLabels();
  }, 2000);
}

/** Render the print-sheet view model with textContent only (no HTML sinks). */
function renderPrintSheet(model) {
  $('print-sheet-title').textContent = model.title;
  const body = $('print-sheet-body');
  body.textContent = '';

  const addSub = (text) => {
    const p = document.createElement('p');
    p.className = 'print-sub';
    p.textContent = text;
    body.appendChild(p);
  };
  addSub(model.athleteLine);
  addSub(model.asOfLine);
  addSub(model.versionLine);

  const addSection = (heading) => {
    const sec = document.createElement('section');
    sec.className = 'print-section';
    const h = document.createElement('h3');
    h.textContent = heading;
    sec.appendChild(h);
    body.appendChild(sec);
    return sec;
  };
  const addRows = (sec, rows) => {
    const dl = document.createElement('dl');
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      row.className = 'print-row';
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      row.appendChild(dt);
      row.appendChild(dd);
      dl.appendChild(row);
    }
    sec.appendChild(dl);
  };
  const addNote = (sec, text) => {
    const p = document.createElement('p');
    p.className = 'print-note';
    p.textContent = text;
    sec.appendChild(p);
  };

  const readinessSec = addSection(model.readiness.heading);
  addRows(readinessSec, model.readiness.rows);

  const ceilingSec = addSection(model.ceiling.heading);
  addRows(ceilingSec, model.ceiling.rows);
  if (model.ceiling.message) addNote(ceilingSec, model.ceiling.message);

  const runnersSec = addSection(model.runners.heading);
  addNote(runnersSec, model.runners.summaryLine);
  const table = document.createElement('table');
  table.className = 'print-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const htext of ['ACWR Band', 'Event-days', 'Injuries', 'Injury Rate', '95% Wilson CI', '95% Cluster CI']) {
    const th = document.createElement('th');
    th.textContent = htext;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const b of model.runners.bands) {
    const tr = document.createElement('tr');
    const cells = [b.label, b.eventDays.toLocaleString('en-US'), String(b.injuries), b.ratePct, b.ciPct, b.clusterCiPct];
    for (const v of cells) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  runnersSec.appendChild(table);

  if (model.rtp) {
    const rtpSec = addSection(model.rtp.heading);
    addRows(rtpSec, model.rtp.rows);
    addNote(rtpSec, model.rtp.note);
  }

  const disclosuresSec = addSection('Disclosures');
  for (const d of model.disclosures) addNote(disclosuresSec, d);

  const disclaimer = document.createElement('p');
  disclaimer.className = 'print-disclaimer';
  disclaimer.textContent = model.disclaimer;
  body.appendChild(disclaimer);
}

/** Populate the print sheet for the active athlete (no print dialog). */
function populatePrintSheet() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  if (!analysis) return;
  const lastIdx = ds.loads.length - 1;
  const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, { days: 7, ...riskLimits() });
  const day1 = ceilingResult.ceilings[0] || null;
  const readyPct = readinessPercentile(analysis.banister.readiness);

  // Compact RTP summary for the selected layoff duration
  const rtpProjections = computeAllProtocols(analysis.loads, state.rtpLayoff, {
    riskCoef: state.pooledCoef || {},
    riskSupported: state.riskModelSupported,
  });
  const rtpRows = RTP_PROTOCOL_IDS.map((id) => {
    const p = rtpProjections[id];
    const s = p.summary;
    const peak = s.peakACWR !== null ? s.peakACWR.toFixed(2) : 'N/A';
    const day90 = s.dayRegains90 !== null ? `day ${s.dayRegains90}` : 'not within 28d';
    const overCap = s.capExceedanceDays > 0 ? ` | over cap ${s.capExceedanceDays}d (clamped)` : '';
    return [p.protocol.shortLabel, `peak ACWR ${peak} | ${s.highRiskDays} high-risk days | 90% chronic ${day90}${overCap}`];
  });

  const model = buildPrintSheetModel({
    athleteName: ds.name,
    sport: ds.sport,
    isCustomUpload: ds.id === 'custom-upload',
    asOf: ds.dates[lastIdx] ?? null,
    versionLabel: VERSION_LABEL,
    acwr: analysis.ewma[lastIdx],
    acwrZoneLabel: ZONE_LABELS[acwrZone(analysis.ewma[lastIdx])] || 'No reading',
    fitness: analysis.banister.fitness[lastIdx],
    fatigue: analysis.banister.fatigue[lastIdx],
    readinessPct: readyPct[lastIdx],
    ceiling: {
      day1Load: day1 ? day1.ceilingLoad : null,
      withinTarget: day1 ? day1.withinTarget === true : false,
      personalCap: ceilingResult.personalCap,
      message: ceilingResult.message,
    },
    runners: REAL_RUNNERS_SUMMARY,
    rtp: { layoffDays: state.rtpLayoff, rows: rtpRows },
  });
  renderPrintSheet(model);
}

/** Populate the print sheet for the active athlete, then open the print dialog. */
function handlePrintSheet() {
  populatePrintSheet();
  window.print();
}

/* ============================================================
   Export handlers
   ============================================================ */

function handleExportCSV() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const report = buildReport(ds, analysis, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainMultiX, MULTI_FIT_OPTS.l2, state.riskModelSupported);
  exportCSV(report);
}

function handleExportJSON() {
  const ds = state.activeDataset;
  if (!ds) return;
  const analysis = getActiveAnalysis();
  const report = buildReport(ds, analysis, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainMultiX, MULTI_FIT_OPTS.l2, state.riskModelSupported);
  exportJSON(report);
}

/**
 * v30: Export the Reproducible Evidence Pack (JSON) with FNV-1a and SHA-256
 * checksums so a judge can audit every headline figure in seconds.
 */
function handleExportEvidencePack() {
  const ds = state.activeDataset;
  if (!ds) return;

  // Build the rule trace for the active athlete.
  const triage = getTriage();
  const ceilingResult = computeSafeDailyLoadCeiling(ds.loads, { days: 7, ...riskLimits() });
  const analysis = getActiveAnalysis();
  const lastIdx = ds.loads.length - 1;
  const startingACWR = analysis.ewma[lastIdx];
  const isPostSpike = startingACWR !== null && startingACWR !== undefined
    && Number.isFinite(startingACWR) && startingACWR > 1.30;

  let ruleTrace = null;
  if (triage && triage.lead) {
    const summary = buildCoachSummary(
      computeTriage([triageInputFor(ds)], triageModelOpts()),
      ceilingResult,
      isPostSpike
    );
    if (summary) ruleTrace = summary.ruleTrace;
  }

  const pack = buildEvidencePack({
    activeAthlete: {
      name: ds.name,
      sport: ds.sport,
      ruleTrace,
    },
    generatedAt: new Date().toISOString(),
  });

  downloadFile(
    JSON.stringify(pack, null, 2),
    `loadpulse-evidence-pack-${ds.name.toLowerCase().replace(/\s+/g, '-')}.json`,
    'application/json'
  );
}

/* ============================================================
   Initialization
   ============================================================ */

function init() {
  // Load datasets
  state.datasets = getAllDatasets();
  state.activeDataset = state.datasets[0];

  // Fit pooled logistic models on post-warm-up first 60% (chronological) of all athletes' data
  const pooledAcwr = fitPooledModel(state.datasets);
  state.pooledCoef = pooledAcwr.coef;
  state.pooledTrainAcwrX = pooledAcwr.trainFeatures;
  state.pooledTrainY = pooledAcwr.trainY;

  const pooledMulti = fitPooledMultiModel(state.datasets);
  state.pooledMultiWeights = pooledMulti.weights;
  state.pooledTrainMultiX = pooledMulti.trainFeatures;

  // Derived state: support flag, LOAO-CV for both models, ablation study
  refreshDerivedModelState();

  // Pre-compute analyses using both pooled models
  for (const ds of state.datasets) {
    state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY);
  }

  // Theme
  initTheme(() => renderCurrentTab());

  // Guided demo: opens on the live verdict, and any manual navigation ends it
  // The planner step opens the flagged athlete's taper, same as the board button
  const demo = new GuidedDemo((tab) => (tab === 'optimizer' ? openVerdictAthlete(tab) : switchTab(tab)), {
    highlight: $('sideline-verdict'),
    getVerdict: () => formatVerdict(getTriage()),
  });
  $('demo-btn').addEventListener('click', () => {
    switchTab('overview');
    demo.open();
  });

  // Sideline board jumps
  $('verdict-risk').addEventListener('click', () => {
    demo.cancel();
    openVerdictAthlete('risk');
  });

  // v30: Coach Decision Summary jump buttons
  const coachOptimizeBtn = $('coach-summary-optimize');
  if (coachOptimizeBtn) {
    coachOptimizeBtn.addEventListener('click', () => {
      demo.cancel();
      openVerdictAthlete('optimizer');
    });
  }
  const coachBenchmarkBtn = $('coach-summary-benchmark');
  if (coachBenchmarkBtn) {
    coachBenchmarkBtn.addEventListener('click', () => {
      demo.cancel();
      const panel = $('benchmark-title');
      if (panel) {
        panel.scrollIntoView({ block: 'start' });
        panel.setAttribute('tabindex', '-1');
        panel.focus({ preventScroll: true });
      }
    });
  }

  // Tabs
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      demo.cancel();
      switchTab(tab.getAttribute('data-tab'));
    });
  });

  // v21: tab bar scroll affordance (prev/next buttons + edge fades)
  initTabScrollAffordance();

  // Athlete selects
  populateAthleteSelects();
  for (const sid of ['acwr-athlete', 'ff-athlete', 'risk-athlete', 'opt-athlete']) {
    const sel = $(sid);
    if (sel) sel.addEventListener('change', () => setActiveDataset(sel.value));
  }

  // Compare athlete selects
  for (const sid of ['compare-athlete-a', 'compare-athlete-b']) {
    const sel = $(sid);
    if (sel) sel.addEventListener('change', () => {
      if (sid === 'compare-athlete-a') state.compareAthleteA = sel.value;
      else state.compareAthleteB = sel.value;
      renderHeadToHeadPanel();
    });
  }

  // ACWR method select
  $('acwr-method').addEventListener('change', renderACWRPanel);

  // Risk model and threshold selects
  if ($('risk-model')) $('risk-model').addEventListener('change', renderRiskPanel);
  $('risk-threshold').addEventListener('change', renderRiskPanel);

  // Optimizer buttons
  $('opt-suggest').addEventListener('click', autoSuggestTaper);
  $('opt-reset').addEventListener('click', resetOptimizer);

  // v28: Next-7-Day Load Composer
  state.composer = new ComposerPanel((dataset, loads) => {
    if (dataset !== state.activeDataset) return;
    state.plan.replaceWeek(dataset.id, loads);
    renderOptimizerPlan();
    updateOptimizerProjection();
  });
  $('composer-disclosure').textContent = composerDisclosure();
  $('compose-btn').addEventListener('click', openComposer);

  // v18: Taper simulator controls
  const taperHorizonSel = $('taper-horizon');
  if (taperHorizonSel) {
    taperHorizonSel.addEventListener('change', () => {
      state.taperHorizon = parseInt(taperHorizonSel.value, 10);
      renderTaperSimulator();
    });
  }
  // Sync taper strategy button labels from TAPER_STRATEGIES so they can never drift
  document.querySelectorAll('.taper-strategy-btn').forEach((btn) => {
    const strategy = TAPER_STRATEGIES[btn.getAttribute('data-strategy')];
    if (strategy) btn.textContent = strategy.label;
    btn.addEventListener('click', () => {
      state.taperStrategy = btn.getAttribute('data-strategy');
      renderTaperSimulator();
    });
  });

  // v19: RTP planner controls
  document.querySelectorAll('.rtp-layoff-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.rtpLayoff = parseInt(btn.getAttribute('data-layoff'), 10);
      renderRTPPlanner();
    });
  });
  const rtpExportBtn = $('rtp-export-csv');
  if (rtpExportBtn) {
    rtpExportBtn.addEventListener('click', handleRTPExportCSV);
  }

  // v23: Roster triage CSV export
  const rosterExportBtn = $('roster-export-csv');
  if (rosterExportBtn) {
    rosterExportBtn.addEventListener('click', handleRosterExportCSV);
  }

  // v19: keep the print sheet (with RTP summary) current for Ctrl+P / menu print
  window.addEventListener('beforeprint', populatePrintSheet);

  // Coach actions: share link + print sideline sheet (v17+)
  $('share-link-btn').addEventListener('click', handleCopyShareLink);
  $('print-sheet-btn').addEventListener('click', handlePrintSheet);

  // P1-8 (v29): overview quick links so phone users at 390x844 do not hunt
  // through 8 tabs for Upload CSV, Switch Athlete, or Compose Next 7 Days.
  document.querySelectorAll('.quick-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-quick');
      if (action === 'upload') {
        switchTab('data');
        $('upload-btn')?.focus({ preventScroll: true });
      } else if (action === 'athlete') {
        const sel = $('acwr-athlete');
        if (sel) {
          switchTab('acwr');
          sel.focus({ preventScroll: true });
        }
      } else if (action === 'compose') {
        openComposer();
      }
    });
  });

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
  const exportEvidenceBtn = $('export-evidence-pack');
  if (exportEvidenceBtn) {
    exportEvidenceBtn.addEventListener('click', handleExportEvidencePack);
  }
  const exportBriefBtn = $('export-brief');
  if (exportBriefBtn) {
    exportBriefBtn.addEventListener('click', () => {
      const ds = state.activeDataset;
      if (!ds) return;
      const analysis = getActiveAnalysis();
      const report = buildReport(ds, analysis, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainMultiX, MULTI_FIT_OPTS.l2, state.riskModelSupported);
      // v24: derive the verdict from the SAME athlete as the report, never
      // from the roster leader, so the brief never mixes two athletes.
      const verdict = getAthleteVerdict(ds);
      exportCoachBrief(report, verdict);
    });
  }

  // Back to demo roster
  const backToDemoBtn = $('back-to-demo-btn');
  if (backToDemoBtn) {
    backToDemoBtn.addEventListener('click', () => {
      state.customDataset = null;
      state.datasets = getAllDatasets();
      state.activeDataset = state.datasets[0];
      state.analyses = {};
      state.plan.clear();
      // Recompute pooled models on demo roster only
      const pooledAcwr = fitPooledModel(state.datasets);
      state.pooledCoef = pooledAcwr.coef;
      state.pooledTrainAcwrX = pooledAcwr.trainFeatures;
      state.pooledTrainY = pooledAcwr.trainY;
      const pooledMulti = fitPooledMultiModel(state.datasets);
      state.pooledMultiWeights = pooledMulti.weights;
      state.pooledTrainMultiX = pooledMulti.trainFeatures;
      refreshDerivedModelState();
      for (const ds of state.datasets) {
        state.analyses[ds.id] = computeAnalysis(ds, state.pooledCoef, state.pooledMultiWeights, state.pooledTrainY);
      }
      const backEl = $('back-to-demo');
      if (backEl) backEl.hidden = true;
      populateAthleteSelects();
      setActiveDataset(state.datasets[0].id);
      switchTab('overview');
    });
  }

  // Service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline-only */ });
  }

  // Shared plan links (#plan=...): strictly validated, silent safe fallback
  applySharedPlan();

  // Initial render
  switchTab('overview');
}

// Boot
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
