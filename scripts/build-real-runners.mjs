#!/usr/bin/env node
/**
 * Build Real-Runners Summary from CC0 DataverseNL Dataset
 *
 * Downloads the WEEKLY competitive runners dataset (never the daily file,
 * because injury rows in the daily file lack preceding healthy days) from
 * DataverseNL (doi:10.34894/UWU9PV, CC0-1.0), computes summary statistics,
 * and writes a compact JS module to js/data/real-runners-summary.js.
 *
 * The raw CSV is deleted after precomputing. Re-run this script to reproduce.
 *
 * Usage: node scripts/build-real-runners.mjs
 *
 * Source: Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive
 * Runners With Machine Learning", Int. J. Sports Physiol. Perform., 2021.
 * Dataset: https://doi.org/10.34894/UWU9PV (CC0-1.0)
 */

import { writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DOI = '10.34894/UWU9PV';
const API_META = `https://dataverse.nl/api/datasets/:persistentId/?persistentId=doi:${DOI}`;
const API_FILE = (id) => `https://dataverse.nl/api/access/datafile/${id}`;
const WEEKLY_FILENAME = 'week_approach_maskedID_timeseries.csv';
const RAW_CSV = '/tmp/loadpulse-weekly-runners.csv';
const OUT_MODULE = join(ROOT, 'js', 'data', 'real-runners-summary.js');

/* ---------- Minimal CSV parser (handles quoted fields) ---------- */
function parseCSVLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { fields.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/* ---------- ROC-AUC (trapezoidal, matches engine) ---------- */
function rocAUC(scores, labels) {
  const n = scores.length;
  let pos = 0, neg = 0;
  for (const l of labels) { if (l === 1) pos++; else neg++; }
  if (pos === 0 || neg === 0) return 0.5;
  const pairs = scores.map((s, i) => ({ s, l: labels[i] }));
  pairs.sort((a, b) => b.s - a.s || a.l - b.l);
  let auc = 0, tp = 0, fp = 0, prevTp = 0, prevFp = 0;
  for (let i = 0; i < n; i++) {
    if (pairs[i].l === 1) tp++; else fp++;
    if (i < n - 1 && pairs[i + 1].s === pairs[i].s) continue;
    auc += (fp - prevFp) * (tp + prevTp) / 2;
    prevTp = tp; prevFp = fp;
  }
  return auc / (pos * neg);
}

/* ---------- Mulberry32 seeded PRNG (matches engine) ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- Athlete-clustered bootstrap CI for AUC ---------- */
function clusteredBootstrapAUC(scores, labels, athleteIds, iterations = 2000, seed = 42) {
  const uniqueAthletes = [...new Set(athleteIds)];
  const byAthlete = new Map();
  for (const a of uniqueAthletes) byAthlete.set(a, []);
  for (let i = 0; i < scores.length; i++) {
    byAthlete.get(athleteIds[i]).push(i);
  }
  const rng = mulberry32(seed);
  const samples = [];
  for (let it = 0; it < iterations; it++) {
    const bootScores = [];
    const bootLabels = [];
    for (let k = 0; k < uniqueAthletes.length; k++) {
      const a = uniqueAthletes[Math.floor(rng() * uniqueAthletes.length)];
      for (const idx of byAthlete.get(a)) {
        bootScores.push(scores[idx]);
        bootLabels.push(labels[idx]);
      }
    }
    const pos = bootLabels.reduce((s, v) => s + v, 0);
    if (pos > 0 && pos < bootLabels.length) {
      samples.push(rocAUC(bootScores, bootLabels));
    }
  }
  samples.sort((a, b) => a - b);
  const alpha = 0.025;
  const lo = samples[Math.floor(alpha * samples.length)] ?? 0.5;
  const hi = samples[Math.min(samples.length - 1, Math.ceil((1 - alpha) * samples.length) - 1)] ?? 0.5;
  return { low: lo, high: hi };
}

/* ---------- Athlete-clustered bootstrap CI for a proportion ----------
 * v27: resamples whole athletes with replacement and recomputes the band
 * injury rate on each resample. Accounts for within-athlete correlation
 * across overlapping event-days, producing a wider (more honest) interval
 * than a naive row-level Wilson CI. Same Mulberry32 PRNG and percentile
 * method as the paired AUC bootstrap above. */
function clusteredBootstrapProportion(items, athleteIds, iterations = 2000, seed = 42) {
  const uniqueAthletes = [...new Set(athleteIds)];
  const byAthlete = new Map();
  for (const a of uniqueAthletes) byAthlete.set(a, []);
  for (let i = 0; i < items.length; i++) {
    byAthlete.get(athleteIds[i]).push(i);
  }
  const rng = mulberry32(seed);
  const samples = [];
  for (let it = 0; it < iterations; it++) {
    let injuries = 0;
    let count = 0;
    for (let k = 0; k < uniqueAthletes.length; k++) {
      const a = uniqueAthletes[Math.floor(rng() * uniqueAthletes.length)];
      for (const idx of byAthlete.get(a)) {
        injuries += items[idx].injury;
        count++;
      }
    }
    if (count > 0) samples.push(injuries / count);
  }
  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor(0.025 * samples.length)] ?? 0;
  const hi = samples[Math.min(samples.length - 1, Math.ceil(0.975 * samples.length) - 1)] ?? 0;
  return { low: lo, high: hi };
}

/* ---------- Paired athlete-bootstrap CI for an AUC difference ----------
 * v25 (P1-4): resamples whole athletes and computes BOTH scores on the same
 * resampled rows, so the difference is a matched (paired) comparison. */
function pairedBootstrapDiff(scoresA, scoresB, labels, athleteIds, iterations = 2000, seed = 42) {
  const uniqueAthletes = [...new Set(athleteIds)];
  const byAthlete = new Map();
  for (const a of uniqueAthletes) byAthlete.set(a, []);
  for (let i = 0; i < labels.length; i++) {
    byAthlete.get(athleteIds[i]).push(i);
  }
  const rng = mulberry32(seed);
  const diffs = [];
  for (let it = 0; it < iterations; it++) {
    const idx = [];
    for (let k = 0; k < uniqueAthletes.length; k++) {
      const a = uniqueAthletes[Math.floor(rng() * uniqueAthletes.length)];
      idx.push(...byAthlete.get(a));
    }
    const bl = idx.map((i) => labels[i]);
    const pos = bl.reduce((s, v) => s + v, 0);
    if (pos === 0 || pos === bl.length) continue;
    const aA = rocAUC(idx.map((i) => scoresA[i]), bl);
    const aB = rocAUC(idx.map((i) => scoresB[i]), bl);
    diffs.push(aA - aB);
  }
  diffs.sort((a, b) => a - b);
  const lo = diffs[Math.floor(0.025 * diffs.length)] ?? 0;
  const hi = diffs[Math.min(diffs.length - 1, Math.ceil(0.975 * diffs.length) - 1)] ?? 0;
  return { low: lo, high: hi };
}

// Pool event-days within each arm, drawing the same whole runners for both.
// Each runner contributes four counts, so no row-level records ship to the app.
export function alertRateContrast(ratios, labels, ids, above, iterations = 2000, seed = 42) {
  if (ratios.length !== labels.length || ratios.length !== ids.length || !Number.isFinite(above)
    || !Number.isSafeInteger(iterations) || iterations < 1) throw new Error('Invalid paired sample');
  const runners = new Map();
  for (let i = 0; i < ratios.length; i++) {
    if (!Number.isFinite(ratios[i]) || ![0, 1].includes(labels[i]) || ids[i] == null) {
      throw new Error('Invalid runner observation');
    }
    if (!runners.has(ids[i])) runners.set(ids[i], [0, 0, 0, 0]);
    const counts = runners.get(ids[i]);
    const offset = ratios[i] > above ? 0 : 2;
    counts[offset]++;
    counts[offset + 1] += labels[i];
  }

  const groups = [...runners.values()];
  const rng = mulberry32(seed);
  function rates(resample) {
    let flagged = 0, hits = 0, quiet = 0, missed = 0;
    for (let i = 0; i < groups.length; i++) {
      const [a, b, c, d] = groups[resample ? Math.floor(rng() * groups.length) : i];
      flagged += a;
      hits += b;
      quiet += c;
      missed += d;
    }
    if (!flagged || !quiet) return null;
    const flaggedRate = hits / flagged;
    const unflaggedRate = missed / quiet;
    return { flaggedRate, unflaggedRate, difference: flaggedRate - unflaggedRate };
  }

  const point = rates(false);
  if (!point) throw new Error('Both flagged and unflagged days are required');
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const draw = rates(true);
    if (draw) samples.push(draw.difference);
  }
  if (!samples.length) throw new Error('No paired resamples with both groups');
  samples.sort((a, b) => a - b);
  return {
    above, ...point, resamples: samples.length,
    ci95Low: samples[Math.floor(0.025 * samples.length)],
    ci95High: samples[Math.ceil(0.975 * samples.length) - 1],
  };
}

/* ---------- Download file ---------- */
async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const text = await res.text();
  writeFileSync(dest, text);
  return text;
}

/* ---------- Main ---------- */
async function main() {
  console.log('Fetching dataset metadata from DataverseNL...');
  const metaRes = await fetch(API_META);
  if (!metaRes.ok) {
    console.error(`FATAL: DataverseNL metadata API returned HTTP ${metaRes.status}`);
    console.error('Could not download real runners dataset. All other fixes are unaffected.');
    process.exit(1);
  }
  const meta = await metaRes.json();
  const files = meta.data.latestVersion.files;
  const weekly = files.find((f) => f.dataFile.filename === WEEKLY_FILENAME);
  if (!weekly) {
    console.error(`FATAL: Could not find ${WEEKLY_FILENAME} in dataset files.`);
    process.exit(1);
  }
  const fileId = weekly.dataFile.id;
  console.log(`Found weekly file: id=${fileId}, size=${weekly.dataFile.filesize} bytes`);

  console.log('Downloading weekly CSV (this is the LARGE file, ~15MB)...');
  const csvText = await download(API_FILE(fileId), RAW_CSV);
  console.log(`Downloaded ${csvText.length} bytes to ${RAW_CSV}`);

  // Parse CSV
  const lines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const headers = parseCSVLine(lines[0]);
  const colIdx = Object.fromEntries(headers.map((h, i) => [h, i]));

  const totalKmsIdx = colIdx['total kms'];
  const totalKms1Idx = colIdx['total kms.1'];
  const totalKms2Idx = colIdx['total kms.2'];
  const athleteIdIdx = colIdx['Athlete ID'];
  const injuryIdx = colIdx['injury'];

  if (totalKmsIdx === undefined || athleteIdIdx === undefined || injuryIdx === undefined) {
    console.error('FATAL: Required columns not found in CSV.');
    process.exit(1);
  }

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim().length === 0) continue;
    const fields = parseCSVLine(lines[i]);
    const w0 = parseFloat(fields[totalKmsIdx]);
    const w1 = totalKms1Idx !== undefined ? parseFloat(fields[totalKms1Idx]) : NaN;
    const w2 = totalKms2Idx !== undefined ? parseFloat(fields[totalKms2Idx]) : NaN;
    const athleteId = fields[athleteIdIdx];
    const injury = parseInt(fields[injuryIdx], 10);
    if (Number.isFinite(w0) && Number.isFinite(injury) && athleteId) {
      rows.push({ w0, w1, w2, athleteId, injury });
    }
  }

  const totalRows = rows.length;
  const uniqueAthletes = new Set(rows.map((r) => r.athleteId));
  const totalAthletes = uniqueAthletes.size;
  const totalInjuries = rows.reduce((s, r) => s + r.injury, 0);

  console.log(`Parsed: ${totalRows} rows, ${totalAthletes} athletes, ${totalInjuries} injuries`);

  // Uncoupled ratio: last week (w0) vs prior 2 weeks avg ((w1+w2)/2)
  const ratioScores = [];
  const ratioLabels = [];
  const ratioAthleteIds = [];
  const kmScores = [];
  const kmLabels = [];
  const kmAthleteIds = [];
  // v25 (P1-4): matched rows - raw last-week km restricted to the SAME
  // ratio-eligible rows, so the two scores are compared on one sample.
  const matchedKmScores = [];
  const matchedKmLabels = [];
  const matchedKmAthleteIds = [];

  for (const r of rows) {
    // Last-week km alone (all rows)
    kmScores.push(r.w0);
    kmLabels.push(r.injury);
    kmAthleteIds.push(r.athleteId);

    // Uncoupled ratio (only when prior weeks have data)
    if (Number.isFinite(r.w1) && Number.isFinite(r.w2)) {
      const priorAvg = (r.w1 + r.w2) / 2;
      if (priorAvg > 0) {
        ratioScores.push(r.w0 / priorAvg);
        ratioLabels.push(r.injury);
        ratioAthleteIds.push(r.athleteId);
        // Same row, raw km score (matched comparison)
        matchedKmScores.push(r.w0);
        matchedKmLabels.push(r.injury);
        matchedKmAthleteIds.push(r.athleteId);
      }
    }
  }

  const ratioAUC = rocAUC(ratioScores, ratioLabels);
  const ratioCI = clusteredBootstrapAUC(ratioScores, ratioLabels, ratioAthleteIds);
  const kmAUC = rocAUC(kmScores, kmLabels);
  const kmCI = clusteredBootstrapAUC(kmScores, kmLabels, kmAthleteIds);
  // v25 (P1-4): matched-row paired comparison
  const matchedKmAUC = rocAUC(matchedKmScores, matchedKmLabels);
  const matchedKmCI = clusteredBootstrapAUC(matchedKmScores, matchedKmLabels, matchedKmAthleteIds);
  const pairedDiff = ratioAUC - matchedKmAUC;
  const pairedCI = pairedBootstrapDiff(ratioScores, matchedKmScores, ratioLabels, ratioAthleteIds);
  const matchedRunners = new Set(matchedKmAthleteIds).size;
  const matchedEvents = matchedKmLabels.reduce((s, v) => s + v, 0);

  console.log(`Uncoupled ratio AUC: ${ratioAUC.toFixed(4)} (95% CI: ${ratioCI.low.toFixed(4)} to ${ratioCI.high.toFixed(4)})`);
  console.log(`Last-week km AUC (all rows): ${kmAUC.toFixed(4)} (95% CI: ${kmCI.low.toFixed(4)} to ${kmCI.high.toFixed(4)})`);
  console.log(`Matched rows: ${matchedRunners} runners, ${matchedKmScores.length} event-days, ${matchedEvents} events`);
  console.log(`Last-week km AUC (matched rows): ${matchedKmAUC.toFixed(4)} (95% CI: ${matchedKmCI.low.toFixed(4)} to ${matchedKmCI.high.toFixed(4)})`);
  console.log(`Paired difference (ratio - matched km): ${pairedDiff.toFixed(5)} (95% CI: ${pairedCI.low.toFixed(5)} to ${pairedCI.high.toFixed(5)})`);

  // Empirical injury rates across ACWR bands (using uncoupled ratio).
  // P2-4 (v29): removed the superseded first counting loop that used wrong
  // half-open boundaries and was immediately reset. Band edges match the
  // shared acwrBandIndex classifier: r < 0.8, 0.8 <= r <= 1.3,
  // 1.3 < r <= 1.5, r > 1.5.
  const bands = [
    { label: '<0.8', count: 0, injuries: 0 },
    { label: '0.8-1.3', count: 0, injuries: 0 },
    { label: '1.3-1.5', count: 0, injuries: 0 },
    { label: '>1.5', count: 0, injuries: 0 },
  ];
  for (let i = 0; i < ratioScores.length; i++) {
    const ratio = ratioScores[i];
    const inj = ratioLabels[i];
    if (ratio < 0.8) { bands[0].count++; bands[0].injuries += inj; }
    else if (ratio <= 1.3) { bands[1].count++; bands[1].injuries += inj; }
    else if (ratio <= 1.5) { bands[2].count++; bands[2].injuries += inj; }
    else { bands[3].count++; bands[3].injuries += inj; }
  }

  // v27: compute athlete-clustered bootstrap 95% CIs for each band.
  // Build per-band row arrays with athlete IDs for the cluster resampling.
  const bandRows = [[], [], [], []];
  const bandAthleteIds = [[], [], [], []];
  for (let i = 0; i < ratioScores.length; i++) {
    const ratio = ratioScores[i];
    const inj = ratioLabels[i];
    const aid = ratioAthleteIds[i];
    let bIdx;
    if (ratio < 0.8) bIdx = 0;
    else if (ratio <= 1.3) bIdx = 1;
    else if (ratio <= 1.5) bIdx = 2;
    else bIdx = 3;
    bandRows[bIdx].push({ injury: inj });
    bandAthleteIds[bIdx].push(aid);
  }

  const acwrBands = bands.map((b, bIdx) => {
    const clusterCI = b.count > 0
      ? clusteredBootstrapProportion(bandRows[bIdx], bandAthleteIds[bIdx])
      : { low: 0, high: 0 };
    return {
      label: b.label,
      count: b.count,
      injuries: b.injuries,
      rate: b.count > 0 ? b.injuries / b.count : 0,
      clusterCi95Low: clusterCI.low,
      clusterCi95High: clusterCI.high,
    };
  });

  console.log('Injury rates by ACWR band:');
  for (const b of acwrBands) {
    console.log(`  ${b.label}: n=${b.count}, injuries=${b.injuries}, rate=${(b.rate * 100).toFixed(2)}%, cluster 95% CI [${(b.clusterCi95Low * 100).toFixed(2)}%, ${(b.clusterCi95High * 100).toFixed(2)}%]`);
  }

  // Build the output module
  const summary = {
    source: {
      doi: DOI,
      title: 'Replication Data for: Injury Prediction In Competitive Runners With Machine Learning',
      authors: 'Lovdal, Azzopardi, den Hartigh',
      journal: 'Int. J. Sports Physiol. Perform., 2021',
      license: 'CC0-1.0',
      url: `https://doi.org/${DOI}`,
      file: WEEKLY_FILENAME,
    },
    totalAthletes,
    totalRows,
    totalInjuries,
    injuryRate: totalInjuries / totalRows,
    uncoupledRatio: {
      auc: Math.round(ratioAUC * 10000) / 10000,
      ci95Low: Math.round(ratioCI.low * 10000) / 10000,
      ci95High: Math.round(ratioCI.high * 10000) / 10000,
      n: ratioScores.length,
      description: 'Last week total km / mean(prior 2 weeks total km), on ratio-eligible event-days',
    },
    lastWeekKm: {
      auc: Math.round(kmAUC * 10000) / 10000,
      ci95Low: Math.round(kmCI.low * 10000) / 10000,
      ci95High: Math.round(kmCI.high * 10000) / 10000,
      n: kmScores.length,
      description: 'Total km in the last week before the event day, all rows',
    },
    // v25 (P1-4): matched-row paired comparison. Both scores are computed on
    // the SAME ratio-eligible event-days, and the difference interval comes
    // from a paired athlete bootstrap (whole athletes resampled, both scores
    // recomputed on each resample).
    matchedComparison: {
      runners: matchedRunners,
      eventDays: matchedKmScores.length,
      events: matchedEvents,
      ratioAuc: Math.round(ratioAUC * 10000) / 10000,
      ratioCi95Low: Math.round(ratioCI.low * 10000) / 10000,
      ratioCi95High: Math.round(ratioCI.high * 10000) / 10000,
      kmAuc: Math.round(matchedKmAUC * 10000) / 10000,
      kmCi95Low: Math.round(matchedKmCI.low * 10000) / 10000,
      kmCi95High: Math.round(matchedKmCI.high * 10000) / 10000,
      pairedDifference: Math.round(pairedDiff * 100000) / 100000,
      pairedCi95Low: Math.round(pairedCI.low * 100000) / 100000,
      pairedCi95High: Math.round(pairedCI.high * 100000) / 100000,
      description: 'Ratio AUC minus raw last-week km AUC on the same matched event-days, with a paired 95% athlete-bootstrap interval',
    },
    acwrBands,
    alertRateContrasts: [1.3, 1.5].map((above) =>
      alertRateContrast(ratioScores, ratioLabels, ratioAthleteIds, above)),
  };

  const moduleContent = `/**
 * Real-World Benchmark: 74 Competitive Runners (CC0)
 *
 * Precomputed from the WEEKLY dataset at https://doi.org/${DOI}
 * (Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive Runners
 * With Machine Learning", Int. J. Sports Physiol. Perform., 2021).
 * License: CC0-1.0. Reproduce with: node scripts/build-real-runners.mjs
 *
 * Zero runtime network calls. This module is generated, do not edit by hand.
 */

export const REAL_RUNNERS_SUMMARY = ${JSON.stringify(summary, null, 2)};
`;

  // Ensure js/data directory exists
  const dataDir = join(ROOT, 'js', 'data');
  if (!existsSync(dataDir)) {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dataDir, { recursive: true });
  }

  writeFileSync(OUT_MODULE, moduleContent);
  console.log(`\nWrote ${OUT_MODULE}`);

  // Delete raw CSV
  if (existsSync(RAW_CSV)) {
    unlinkSync(RAW_CSV);
    console.log(`Deleted raw CSV: ${RAW_CSV}`);
  }

  console.log('\nDone. Summary:');
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((err) => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
