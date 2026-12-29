/**
 * Real-World Benchmark: 74 Competitive Runners (CC0)
 *
 * Precomputed from the WEEKLY dataset at https://doi.org/10.34894/UWU9PV
 * (Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive Runners
 * With Machine Learning", Int. J. Sports Physiol. Perform., 2021).
 * License: CC0-1.0. Reproduce with: node scripts/build-real-runners.mjs
 *
 * Zero runtime network calls. This module is generated, do not edit by hand.
 */

export const REAL_RUNNERS_SUMMARY = {
  "source": {
    "doi": "10.34894/UWU9PV",
    "title": "Replication Data for: Injury Prediction In Competitive Runners With Machine Learning",
    "authors": "Lovdal, Azzopardi, den Hartigh",
    "journal": "Int. J. Sports Physiol. Perform., 2021",
    "license": "CC0-1.0",
    "url": "https://doi.org/10.34894/UWU9PV",
    "file": "week_approach_maskedID_timeseries.csv"
  },
  "totalAthletes": 74,
  "totalRows": 42798,
  "totalInjuries": 575,
  "injuryRate": 0.01343520725267536,
  "uncoupledRatio": {
    "auc": 0.5299,
    "ci95Low": 0.5089,
    "ci95High": 0.5511,
    "n": 39374,
    "description": "Last week total km / mean(prior 2 weeks total km), on ratio-eligible event-days"
  },
  "lastWeekKm": {
    "auc": 0.5364,
    "ci95Low": 0.5084,
    "ci95High": 0.5708,
    "n": 42798,
    "description": "Total km in the last week before the event day, all rows"
  },
  "matchedComparison": {
    "runners": 73,
    "eventDays": 39374,
    "events": 551,
    "ratioAuc": 0.5299,
    "ratioCi95Low": 0.5089,
    "ratioCi95High": 0.5511,
    "kmAuc": 0.5188,
    "kmCi95Low": 0.4889,
    "kmCi95High": 0.5539,
    "pairedDifference": 0.01109,
    "pairedCi95Low": -0.03104,
    "pairedCi95High": 0.04989,
    "description": "Ratio AUC minus raw last-week km AUC on the same matched event-days, with a paired 95% athlete-bootstrap interval"
  },
  "acwrBands": [
    {
      "label": "<0.8",
      "count": 10891,
      "injuries": 130,
      "rate": 0.011936461298319713,
      "clusterCi95Low": 0.009456481821520382,
      "clusterCi95High": 0.014592782488661013
    },
    {
      "label": "0.8-1.3",
      "count": 18108,
      "injuries": 265,
      "rate": 0.014634415727855092,
      "clusterCi95Low": 0.011618625277161863,
      "clusterCi95High": 0.017885852090032156
    },
    {
      "label": "1.3-1.5",
      "count": 3698,
      "injuries": 49,
      "rate": 0.01325040562466198,
      "clusterCi95Low": 0.009569377990430622,
      "clusterCi95High": 0.017538365173817728
    },
    {
      "label": ">1.5",
      "count": 6677,
      "injuries": 107,
      "rate": 0.016025161000449303,
      "clusterCi95Low": 0.011530071673418511,
      "clusterCi95High": 0.021220527045769766
    }
  ],
  "alertRateContrasts": [
    {
      "above": 1.3,
      "flaggedRate": 0.015036144578313253,
      "unflaggedRate": 0.013621159350322425,
      "difference": 0.0014149852279908282,
      "resamples": 2000,
      "ci95Low": -0.0011890861104586845,
      "ci95High": 0.0043629957946274
    },
    {
      "above": 1.5,
      "flaggedRate": 0.016025161000449303,
      "unflaggedRate": 0.013579227452059821,
      "difference": 0.0024459335483894822,
      "resamples": 2000,
      "ci95Low": -0.0011709829892167616,
      "ci95High": 0.006585959456704798
    }
  ]
};
