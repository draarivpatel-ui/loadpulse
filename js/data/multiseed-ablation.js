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
  "description": "Multi-seed stability of 4-variant feature ablation across repeated simulated seasons. All variants use identical fit options.",
  "variants": {
    "variant1": {
      "label": "ACWR-only",
      "features": "[1, x, x^2]",
      "temporal": {
        "meanAuc": 0.48,
        "sdAuc": 0.0803,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0
      },
      "loao": {
        "meanAuc": 0.4777,
        "sdAuc": 0.0685,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0
      }
    },
    "variant2": {
      "label": "ACWR + fatigue",
      "features": "[1, x, x^2, fatigue14 - 1]",
      "temporal": {
        "meanAuc": 0.488,
        "sdAuc": 0.0909,
        "meanDeltaAuc": 0.008,
        "sdDeltaAuc": 0.0514,
        "pctSeedsImproved": 68
      },
      "loao": {
        "meanAuc": 0.4788,
        "sdAuc": 0.0692,
        "meanDeltaAuc": 0.0011,
        "sdDeltaAuc": 0.0454,
        "pctSeedsImproved": 52
      }
    },
    "variant3": {
      "label": "ACWR + monotony",
      "features": "[1, x, x^2, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5699,
        "sdAuc": 0.1263,
        "meanDeltaAuc": 0.0899,
        "sdDeltaAuc": 0.1231,
        "pctSeedsImproved": 72
      },
      "loao": {
        "meanAuc": 0.5694,
        "sdAuc": 0.0815,
        "meanDeltaAuc": 0.0917,
        "sdDeltaAuc": 0.091,
        "pctSeedsImproved": 80
      }
    },
    "variant4": {
      "label": "Full multi-feature",
      "features": "[1, x, x^2, fatigue14 - 1, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5689,
        "sdAuc": 0.1279,
        "meanDeltaAuc": 0.0888,
        "sdDeltaAuc": 0.1208,
        "pctSeedsImproved": 72
      },
      "loao": {
        "meanAuc": 0.5645,
        "sdAuc": 0.0858,
        "meanDeltaAuc": 0.0868,
        "sdDeltaAuc": 0.0909,
        "pctSeedsImproved": 82
      }
    }
  }
};
