/**
 * Reproducible Evidence Pack Engine (v30)
 *
 * Builds a downloadable JSON evidence pack that lets a sports-science judge
 * audit every headline figure in seconds:
 * - the deterministic matched 73-runner / 39,374-event-day AUC/CI comparison
 *   (0.5299 vs 0.5188, paired +0.0111),
 * - the 50-seed temporal ablation table,
 * - the active athlete's rule trace,
 * - deterministic FNV-1a and SHA-256 checksums of the exported payload.
 *
 * Pure deterministic JS. Zero external dependencies. Both hash functions are
 * implemented from their public specifications so the same input always
 * produces the same digest in the browser and in Node tests.
 */

import { REAL_RUNNERS_SUMMARY } from '../data/real-runners-summary.js';
import { MULTISEED_ABLATION } from '../data/multiseed-ablation.js';
import { VERSION, VERSION_LABEL } from '../version.js';

/* ============================================================
   FNV-1a 32-bit hash
   ============================================================ */

/**
 * Compute the FNV-1a 32-bit hash of a string.
 * @param {string} input
 * @returns {string} 8-character lowercase hex digest
 */
export function fnv1a(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/* ============================================================
   SHA-256 (pure JS, synchronous, deterministic)
   ============================================================ */

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256RoTr(x, n) { return (x >>> n) | (x << (32 - n)); }

/**
 * Compute the SHA-256 digest of a string (UTF-8 encoded).
 * @param {string} input
 * @returns {string} 64-character lowercase hex digest
 */
export function sha256(input) {
  // UTF-8 encode
  const bytes = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair
      const high = code;
      const low = input.charCodeAt(++i);
      code = 0x10000 + ((high & 0x3ff) << 10) + (low & 0x3ff);
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }

  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  // 64-bit big-endian length (we only support up to 2^32 bits, well beyond any payload)
  for (let i = 7; i >= 0; i--) {
    bytes.push((bitLen / Math.pow(2, i * 8)) & 0xff);
  }

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  const w = new Array(64);

  for (let block = 0; block < bytes.length; block += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = (bytes[block + t * 4] << 24) | (bytes[block + t * 4 + 1] << 16)
        | (bytes[block + t * 4 + 2] << 8) | bytes[block + t * 4 + 3];
    }
    for (let t = 16; t < 64; t++) {
      const s0 = sha256RoTr(w[t - 15], 7) ^ sha256RoTr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = sha256RoTr(w[t - 2], 17) ^ sha256RoTr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

    for (let t = 0; t < 64; t++) {
      const S1 = sha256RoTr(e, 6) ^ sha256RoTr(e, 11) ^ sha256RoTr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) | 0;
      const S0 = sha256RoTr(a, 2) ^ sha256RoTr(a, 13) ^ sha256RoTr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => (x >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

/* ============================================================
   Evidence pack builder
   ============================================================ */

/**
 * Replay two strict weekly distance cutoffs on the matched sample. The
 * published bands include the upper endpoint. They cannot resolve other
 * thresholds, daily EWMA values or individual runner outcomes.
 */
export function weeklyAlertCounts(summary = REAL_RUNNERS_SUMMARY) {
  const { acwrBands: bands, matchedComparison: matched } = summary;
  const labels = ['<0.8', '0.8-1.3', '1.3-1.5', '>1.5'];
  if (bands.length !== labels.length || labels.some((label, i) => bands[i]?.label !== label)
    || bands.some(({ count, injuries }) => !Number.isSafeInteger(count) || count < 0
      || !Number.isSafeInteger(injuries) || injuries < 0 || injuries > count)
    || bands.reduce((n, b) => n + b.count, 0) !== matched.eventDays
    || bands.reduce((n, b) => n + b.injuries, 0) !== matched.events) {
    throw new Error('Weekly bands do not match the eligible event-days');
  }
  return [1.3, 1.5].map((above, i) => {
    const flagged = bands.slice(i + 2);
    const flaggedDays = flagged.reduce((n, b) => n + b.count, 0);
    const flaggedEvents = flagged.reduce((n, b) => n + b.injuries, 0);
    return {
      above, flaggedDays, flaggedEvents,
      flaggedWithoutEvent: flaggedDays - flaggedEvents,
      missedEvents: matched.events - flaggedEvents,
      flagRate: matched.eventDays ? flaggedDays / matched.eventDays : null,
      eventCoverage: matched.events ? flaggedEvents / matched.events : null,
    };
  });
}

/**
 * Build the reproducible evidence pack payload (without checksums).
 *
 * @param {object} opts
 * @param {object} opts.activeAthlete - {name, sport, loads, ruleTrace}
 * @param {string} opts.generatedAt - ISO timestamp
 * @returns {object}
 */
export function buildEvidencePayload(opts = {}) {
  const { activeAthlete = null, generatedAt = '' } = opts;
  const matched = REAL_RUNNERS_SUMMARY.matchedComparison;
  const bands = REAL_RUNNERS_SUMMARY.acwrBands;

  return {
    meta: {
      tool: 'LoadPulse',
      version: VERSION,
      versionLabel: VERSION_LABEL,
      competition: 'AQX Sports Analytics Data Bowl 5.0',
      generated: generatedAt,
      purpose: 'Reproducible evidence pack: every headline figure a judge can audit in seconds.',
    },
    realRunnerBenchmark: {
      source: REAL_RUNNERS_SUMMARY.source,
      totalAthletes: REAL_RUNNERS_SUMMARY.totalAthletes,
      totalRows: REAL_RUNNERS_SUMMARY.totalRows,
      totalInjuries: REAL_RUNNERS_SUMMARY.totalInjuries,
      matchedComparison: {
        runners: matched.runners,
        eventDays: matched.eventDays,
        events: matched.events,
        ratioAuc: matched.ratioAuc,
        ratioCi95: [matched.ratioCi95Low, matched.ratioCi95High],
        kmAuc: matched.kmAuc,
        kmCi95: [matched.kmCi95Low, matched.kmCi95High],
        pairedDifference: matched.pairedDifference,
        pairedCi95: [matched.pairedCi95Low, matched.pairedCi95High],
        interpretation: 'Paired 95% athlete-bootstrap interval crosses zero: both scores discriminate weakly and which ranks higher is uncertain.',
      },
      weeklyDistanceAlerts: {
        definition: 'Last week km divided by mean km in the two prior weeks, strictly above each cutoff on matched event-days. Descriptive only. The planner uses daily EWMA.',
        counts: weeklyAlertCounts(),
        rateMethod: 'Flagged minus unflagged injury proportions on matched event-days. Paired percentile 95% intervals resample whole runners with replacement, seed 42.',
        rateContrasts: REAL_RUNNERS_SUMMARY.alertRateContrasts.map((row) => ({ ...row })),
      },
      acwrBands: bands.map((b) => ({
        label: b.label,
        eventDays: b.count,
        injuries: b.injuries,
        rate: b.rate,
        clusterCi95: [b.clusterCi95Low, b.clusterCi95High],
      })),
    },
    multiseedAblation: {
      numSeeds: MULTISEED_ABLATION.numSeeds,
      fitOpts: MULTISEED_ABLATION.fitOpts,
      description: MULTISEED_ABLATION.description,
      variants: Object.values(MULTISEED_ABLATION.variants).map((v) => ({
        label: v.label,
        features: v.features,
        temporal: {
          meanAuc: v.temporal.meanAuc,
          sdAuc: v.temporal.sdAuc,
          nSeedsEligible: v.temporal.nSeedsEligible,
          nSeedsTotal: v.temporal.nSeedsTotal,
          nAthleteFoldsEligible: v.temporal.nAthleteFoldsEligible,
          nAthleteFoldsTotal: v.temporal.nAthleteFoldsTotal,
        },
        loao: {
          meanAuc: v.loao.meanAuc,
          sdAuc: v.loao.sdAuc,
          nSeedsEligible: v.loao.nSeedsEligible,
          nSeedsTotal: v.loao.nSeedsTotal,
        },
      })),
    },
    activeAthleteRuleTrace: activeAthlete ? {
      name: activeAthlete.name,
      sport: activeAthlete.sport,
      ruleTrace: activeAthlete.ruleTrace,
    } : null,
    honestyDisclosure: {
      aiAssisted: 'This project was built with AI coding tools (large language models contributed to code, tests, and documentation).',
      synthesizedVoice: 'Any narration or voiceover in demo media is synthesized.',
      acwrCaveat: 'ACWR is used strictly as a transparent planning convention, not a validated causal injury-prevention cutoff (Impellizzeri et al. 2020).',
      realWorldResult: 'On 74 real competitive runners, both workload scores discriminate weakly and their difference is uncertain. The daily ceiling is therefore rule-based, not model-based.',
    },
  };
}

/**
 * Build the complete evidence pack including deterministic checksums.
 * The checksums cover the canonical JSON serialization of the payload
 * (without the checksums field itself), so a judge can recompute them.
 *
 * @param {object} opts - passed through to buildEvidencePayload
 * @returns {object} full evidence pack with checksums
 */
export function buildEvidencePack(opts = {}) {
  const payload = buildEvidencePayload(opts);
  const canonical = JSON.stringify(payload);
  return {
    ...payload,
    checksums: {
      algorithm: 'FNV-1a-32 and SHA-256 over the canonical JSON of this payload (excluding the checksums field)',
      fnv1a32: fnv1a(canonical),
      sha256: sha256(canonical),
      canonicalBytes: canonical.length,
    },
  };
}

/**
 * Verify an evidence pack's checksums against its payload.
 * @param {object} pack - a parsed evidence pack
 * @returns {{fnv1aOk: boolean, sha256Ok: boolean}}
 */
export function verifyEvidencePack(pack) {
  if (!pack || !pack.checksums) return { fnv1aOk: false, sha256Ok: false };
  const { checksums, ...payload } = pack;
  const canonical = JSON.stringify(payload);
  return {
    fnv1aOk: fnv1a(canonical) === checksums.fnv1a32,
    sha256Ok: sha256(canonical) === checksums.sha256,
  };
}
