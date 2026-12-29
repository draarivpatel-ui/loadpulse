/**
 * Multi-Seed Ablation Stability Summary
 *
 * Precomputed by scripts/run-multiseed-ablation.mjs across 50
 * deterministic synthetic seasons (seeds 1..50).
 * All 4 variants use IDENTICAL fit options so no variant is confounded.
 *
 * Zero runtime network calls. This module is generated, do not edit by hand.
 * Reproduce with: node scripts/run-multiseed-ablation.mjs 50
 */

export const MULTISEED_ABLATION = {
  "numSeeds": 50,
  "fitOpts": {
    "learningRate": 0.1,
    "iterations": 3000,
    "l2": 0.01
  },
  "warmupDays": 7,
  "rosterSize": 4,
  "seasonDays": 112,
  "description": "Multi-seed stability of 4-variant feature ablation across repeated simulated seasons. All variants use identical fit options. P0-2: undefined single-class AUCs are filtered with a shared eligibility mask across variants (never added as 0); eligible denominators are reported per variant.",
  "variants": {
    "variant1": {
      "label": "ACWR-only",
      "features": "[1, x, x^2]",
      "temporal": {
        "meanAuc": 0.4952,
        "sdAuc": 0.0723,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 194,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0,
        "nSeedsComparable": 50
      },
      "loao": {
        "meanAuc": 0.4777,
        "sdAuc": 0.0685,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 200,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0,
        "nSeedsComparable": 50
      }
    },
    "variant2": {
      "label": "ACWR + fatigue",
      "features": "[1, x, x^2, fatigue14 - 1]",
      "temporal": {
        "meanAuc": 0.5027,
        "sdAuc": 0.0807,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 194,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0074,
        "sdDeltaAuc": 0.0538,
        "pctSeedsImproved": 68,
        "nSeedsComparable": 50
      },
      "loao": {
        "meanAuc": 0.4788,
        "sdAuc": 0.0692,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 200,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0011,
        "sdDeltaAuc": 0.0454,
        "pctSeedsImproved": 52,
        "nSeedsComparable": 50
      }
    },
    "variant3": {
      "label": "ACWR + monotony",
      "features": "[1, x, x^2, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5858,
        "sdAuc": 0.1132,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 194,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0906,
        "sdDeltaAuc": 0.1238,
        "pctSeedsImproved": 72,
        "nSeedsComparable": 50
      },
      "loao": {
        "meanAuc": 0.5694,
        "sdAuc": 0.0815,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 200,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0917,
        "sdDeltaAuc": 0.091,
        "pctSeedsImproved": 80,
        "nSeedsComparable": 50
      }
    },
    "variant4": {
      "label": "Full multi-feature",
      "features": "[1, x, x^2, fatigue14 - 1, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5845,
        "sdAuc": 0.1143,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 194,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0892,
        "sdDeltaAuc": 0.1217,
        "pctSeedsImproved": 72,
        "nSeedsComparable": 50
      },
      "loao": {
        "meanAuc": 0.5645,
        "sdAuc": 0.0858,
        "nSeedsEligible": 50,
        "nSeedsTotal": 50,
        "nAthleteFoldsEligible": 200,
        "nAthleteFoldsTotal": 200,
        "meanDeltaAuc": 0.0868,
        "sdDeltaAuc": 0.0909,
        "pctSeedsImproved": 82,
        "nSeedsComparable": 50
      }
    }
  }
};
