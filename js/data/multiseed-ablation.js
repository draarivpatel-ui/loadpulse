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
        "meanAuc": 0.5042,
        "sdAuc": 0.0759,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0
      },
      "loao": {
        "meanAuc": 0.4955,
        "sdAuc": 0.0731,
        "meanDeltaAuc": 0,
        "sdDeltaAuc": 0,
        "pctSeedsImproved": 0
      }
    },
    "variant2": {
      "label": "ACWR + fatigue",
      "features": "[1, x, x^2, fatigue14 - 1]",
      "temporal": {
        "meanAuc": 0.5044,
        "sdAuc": 0.0729,
        "meanDeltaAuc": 0.0002,
        "sdDeltaAuc": 0.0416,
        "pctSeedsImproved": 54
      },
      "loao": {
        "meanAuc": 0.4742,
        "sdAuc": 0.0806,
        "meanDeltaAuc": -0.0213,
        "sdDeltaAuc": 0.0503,
        "pctSeedsImproved": 34
      }
    },
    "variant3": {
      "label": "ACWR + monotony",
      "features": "[1, x, x^2, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5502,
        "sdAuc": 0.063,
        "meanDeltaAuc": 0.046,
        "sdDeltaAuc": 0.1025,
        "pctSeedsImproved": 72
      },
      "loao": {
        "meanAuc": 0.5401,
        "sdAuc": 0.0478,
        "meanDeltaAuc": 0.0446,
        "sdDeltaAuc": 0.069,
        "pctSeedsImproved": 74
      }
    },
    "variant4": {
      "label": "Full multi-feature",
      "features": "[1, x, x^2, fatigue14 - 1, max(0, monotony7 - 1.5)]",
      "temporal": {
        "meanAuc": 0.5527,
        "sdAuc": 0.0621,
        "meanDeltaAuc": 0.0485,
        "sdDeltaAuc": 0.0936,
        "pctSeedsImproved": 76
      },
      "loao": {
        "meanAuc": 0.5206,
        "sdAuc": 0.0607,
        "meanDeltaAuc": 0.0251,
        "sdDeltaAuc": 0.0592,
        "pctSeedsImproved": 64
      }
    }
  }
};
