# LoadPulse: Devpost Submission Pack

**Competition:** AQX Sports Analytics Data Bowl 5.0
**Project:** LoadPulse: Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench
**Live URL:** https://aariv.xyz/loadpulse/
**Demo Video:** https://youtu.be/q8RRN8pwp84
**Repo URL:** https://github.com/draarivpatel-ui/loadpulse
**Deadline:** January 5, 2027

---

## Short Tagline (60 chars)

Zero-backend athlete workload and injury-risk workbench

---

## Elevator Pitch (280 chars)

LoadPulse puts four sports-science engines in your browser: EWMA and rolling ACWR with coupling-bias visualization, Banister Fitness-Fatigue modeling, a dual-validated logistic injury-risk classifier with temporal and cross-athlete held-out strategies plus bootstrap confidence intervals, and a 7-day tapering optimizer with smooth load ramps and close-call warnings. Zero backend, zero CDN, fully offline. 364 unit tests verify every formula.

---

## Problem Statement

Sports scientists and strength coaches rely on spreadsheet formulas or expensive proprietary platforms to monitor athlete workload and injury risk. These tools are slow, opaque, and inaccessible offline. The Acute:Chronic Workload Ratio (ACWR) is widely used but frequently miscalculated: the coupled rolling-average formulation mathematically biases the ratio toward 1.0, masking dangerous load spikes. Coaches need a transparent, rigorous, and accessible tool that shows them exactly what the math does and why.

---

## Our Solution

LoadPulse is a static web app that runs entirely in the browser with zero backend, zero external dependencies, and full offline support via a service worker. It implements four interconnected analytics engines:

### 1. EWMA and Rolling ACWR Engine

- **EWMA ACWR** (Williams et al. 2017): acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069. Responds faster to load spikes than rolling averages.
- **Coupled rolling 7:28 ACWR**: chronic window includes the acute window, biasing the ratio toward 1.0.
- **Uncoupled rolling 7:28 ACWR**: chronic window is the 28 days before the acute window, fully separate.
- **Coupling bias chart**: zero-centered difference chart (coupled minus uncoupled) with a clear y=0 reference line. Negative values show exactly how much the coupled ratio understates danger during load spikes.

### 2. Banister Impulse-Response Model

- Fitness: tau1 = 42 days, k1 = 1.0 (slow-decaying positive adaptation)
- Fatigue: tau2 = 7 days, k2 = 2.0 (fast-decaying negative response)
- Readiness = 50 + Fitness - Fatigue
- Dual-curve SVG chart shows the supercompensation effect: readiness peaks after fatigue clears during a taper.

### 3. Logistic Injury-Risk Model with Dual Validation

- U-shaped logistic model: risk = sigmoid(b0 + b1*(ACWR-1.0) + b2*(ACWR-1.0)^2)
- **Deterministic fitting**: batch gradient descent with L2 regularization on a pooled multi-athlete training set
- **Temporal Held-Out Validation**: trains on the earliest 60% of days (days 0-66), tests on the strictly future 40% (days 67-111). Zero future leakage, matching time-ordered validation best practices used in winning sports-analytics submissions.
- **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on 3 athletes, tests on the completely unseen 4th. Tests true cross-athlete generalization.
- **95% Bootstrap Confidence Intervals**: 1000 seeded bootstrap iterations for both AUC and Brier score, displayed alongside point estimates (e.g., "AUC 0.91 (95% CI: 0.79 to 0.99)").
- **Low-Confidence Warnings**: automatic badges when positive injury events fall below 10 or CI width exceeds 0.25, honestly flagging unreliable metrics.
- **Brier score** with base-rate baseline comparison: model is only marked green when it beats the baseline
- **Precision/Recall/F1** at configurable thresholds (0.10 sensitive, 0.20 balanced, 0.30 specific)
- **Calibration plot**: 10-bin reliability diagram comparing predicted vs observed frequency
- **Four deterministic synthetic benchmark seasons**: Varsity Basketball Guard (ends in danger zone, ACWR > 1.5), Soccer Midfielder (sweet spot), Track 800m Sprinter (undertrained), Baseball Pitcher (caution). Each is 112 days with sport-specific weekly patterns, game-day spikes, and injury labels generated from a confounder-rich hazard model (non-quadratic ACWR thresholds, 14-day cumulative fatigue, weekly monotony, seeded sleep/recovery variability, 7-day warm-up). This breaks the [1, x, x^2] circularity of naive synthetic data.
- **Custom CSV upload**: judges can upload their own athlete logs in raw load format (date,load,injury,notes) or sRPE format (date,duration_min,rpe,injury,notes, load = duration x RPE per Foster method). Template download includes 35 days of sample data and passes the upload validator on round-trip.

### 4. 7-Day Load Taper Planner

- Interactive "What-If Next 7 Days" planner with editable daily loads
- Real-time ACWR projection as loads change
- **Auto-Suggest Taper**: binary-searches optimal daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot
- **Smooth daily ramps**: day-over-day load changes capped at 35% to prevent jarring jumps
- **Danger-zone monotonic reduction**: when ACWR > 1.5, the plan never increases load day-over-day
- **Zero-load trap fix**: after a full rest week, the rebuild starts from a sensible non-zero base load
- Targets the middle of the sweet spot when out of range, maintains current ACWR when in range
- Enforces minimum load floor (30% of recent average) to prevent fitness decay
- Validates every plan against hard danger caps (ACWR above 1.5)
- Fitness preservation check: confirms at least 85% of current fitness is retained

### 5. Guided Judge Demo

A 6-step interactive walkthrough covers: (1) welcome and offline architecture, (2) EWMA vs rolling ACWR with coupling bias, (3) Banister Fitness-Fatigue model, (4) injury-risk validation metrics, (5) tapering optimizer, (6) data upload and export. Each step can deep-link to the relevant tab. The demo opens on the red-zone basketball guard for immediate danger-zone detection.

---

## Technical Architecture

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Vanilla JS (ES modules) | Zero frameworks, zero build step |
| Charts | Hand-rolled SVG | Interactive tooltips, responsive viewBox |
| Styling | CSS custom properties | Light/dark theme, system preference detection |
| Offline | Service worker (cache-first) | All 14 assets cached; cleanup scoped to loadpulse- prefix |
| Tests | node:test (built-in) | 364 deterministic unit tests |
| Checks | Custom Node script | Syntax, zero external URLs, .nojekyll |
| Hosting | GitHub Pages / static | .nojekyll for zero-config deployment |

### Zero External Runtime URLs

Verified by `npm run check`: no CDNs, no external fonts, no analytics, no tracking pixels, no third-party APIs. The only URLs in the codebase are W3C XML namespace identifiers (required for SVG) and documentation links in comments.

### Determinism

All computation is pure deterministic JavaScript. The synthetic data generator uses a seeded mulberry32 PRNG. The logistic regression uses deterministic batch gradient descent. Same inputs always produce byte-identical outputs. This makes every result reproducible and every test reliable.

---

## Testing

**Verified test count: 364 tests, 364 passed, 0 failed, 0 skipped.**

```bash
npm test        # node --test tests/
npm run check   # syntax + zero external URLs + .nojekyll
```

### Test Coverage by Module

| Module | Tests | What Is Verified |
|---|---|---|
| ewma.js | 46 | Decay constants, recurrence relation, coupled vs uncoupled math, coupling bias direction, zone classification boundaries |
| banister.js | 33 | Impulse response decay rates, steady-state convergence, readiness formula, taper supercompensation, normalization |
| injury-risk.js | 133 | Sigmoid properties, U-shaped risk curve, logistic regression fitting (gradient descent + L2), chronological temporal split with zero future leakage, LOAO-CV, deterministic bootstrap 95% CIs with low-confidence flags, held-out evaluation, base-rate Brier baseline, exact Brier scores, exact ROC-AUC values, precision/recall at thresholds, calibration bins |
| csv.js | 66 | Quoted fields, embedded commas, escaped quotes, CRLF/CR line endings, invalid rows, round-trip integrity, 35-row template validity, upload validator round-trip, sRPE mode (duration_min x rpe) |
| optimizer.js | 54 | Projection accuracy, taper constraints (floor, cap, target), smooth daily ramp caps, danger-zone monotonic reduction, zero-load trap fix, plan validation, determinism, fitness preservation |
| datasets.js | 32 | PRNG determinism, uniform distribution, profile integrity, season generation, date consecutiveness, injury label validity, 7-day warm-up period, ending-zone differentiation (red-zone > 1.5, sweet-spot 0.8-1.3, undertrained < 0.8, caution 1.3-1.5) |

---

## AI-Assisted Development Disclosure

This project was developed by a solo developer with AI assistance from Mistral Vibe (Mistral AI coding agent). The analytics engine, user interface, test suite, and documentation were authored collaboratively with the AI agent under continuous human direction and review. An automated suite of 364 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated text, images, or code is presented as human-original work.

---

## What Makes LoadPulse Different

1. **Coupling bias made visible.** Most ACWR tools hide the mathematical coupling problem. LoadPulse shows coupled and uncoupled side by side with a dedicated zero-centered bias chart, educating coaches about why the choice of formula matters.

2. **Dual validation with uncertainty quantification, not just discrimination.** The injury-risk module validates with two complementary strategies: temporal held-out (train on past, test on strictly future days with zero leakage) and Leave-One-Athlete-Out CV (train on 3 athletes, test on the unseen 4th). Both report 95% bootstrap confidence intervals and automatic low-confidence warnings for small samples. A model that ranks well but predicts poorly calibrated probabilities, or that cannot generalize to unseen athletes, is dangerous in practice.

3. **Optimizer with constraints, not just alerts.** The tapering optimizer does not just warn about red-zone athletes. It computes actionable daily load targets that respect fitness preservation floors, hard safety caps, and smooth day-over-day ramp limits.

4. **Judges can bring their own data.** CSV upload and template download mean any judge can test the engine with real athlete logs from their own program. The 35-day template passes the upload validator on round-trip.

5. **Truly zero backend.** Not "serverless" or "JAMstack." Zero server. Zero external requests. The service worker makes it work on an airplane with no WiFi, and cache cleanup is scoped to the loadpulse- prefix so it never interferes with other apps on the same domain.

---

## Validated Model Performance

Exact per-athlete metrics (deterministic, reproducible):

### Temporal Held-Out (train days 0-66, test days 67-111)

| Athlete | AUC (95% CI) | Brier (95% CI) |
|---|---|---|
| Varsity Basketball Guard | 0.9144 (0.7941 to 0.9924) | 0.1769 (0.1029 to 0.2597) |
| Soccer Midfielder | 0.6341 (0.2558 to 1.0000) | 0.0818 (0.0321 to 0.1480) |
| Track 800m Sprinter | 0.4037 (0.1926 to 0.6010) | 0.2014 (0.1158 to 0.3021) |
| Baseball Pitcher | 0.5771 (0.3872 to 0.7895) | 0.1800 (0.0985 to 0.2766) |

Temporal AUC range: 0.4037 to 0.9144

### Leave-One-Athlete-Out CV

| Athlete | AUC (95% CI) | Brier (95% CI) |
|---|---|---|
| Varsity Basketball Guard | 0.6414 (0.4693 to 0.7912) | 0.1402 (0.0968 to 0.1908) |
| Soccer Midfielder | 0.6292 (0.4167 to 0.8196) | 0.0902 (0.0543 to 0.1305) |
| Track 800m Sprinter | 0.4066 (0.2566 to 0.5573) | 0.1592 (0.1069 to 0.2178) |
| Baseball Pitcher | 0.5146 (0.3511 to 0.6549) | 0.1281 (0.0834 to 0.1766) |

LOAO AUC range: 0.4066 to 0.6414

## Methodological References

- Williams, S., et al. (2017). "Better way to determine the acute:chronic workload ratio?" *British Journal of Sports Medicine*. EWMA ACWR formulation.
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot and danger zone.
- Hulin, B. T., et al. (2014). "Spikes in acute workload are associated with increased injury risk in elite cricket fast bowlers." *British Journal of Sports Medicine*. Coupled vs uncoupled formulations.
- Impellizzeri, F. M., Tenan, M. S., Kempton, T., Novak, A., & Coutts, A. J. (2020). "Acute:Chronic Workload Ratio: Conceptual Issues and Fundamental Pitfalls." *International Journal of Sports Physiology and Performance*, 15(6), 907-913. Critical analysis of ACWR limitations including mathematical coupling and construct validity concerns. LoadPulse addresses these pitfalls through side-by-side coupled/uncoupled visualization and rigorous held-out validation.
- Foster, C., et al. (2001). "A new approach to monitoring exercise training." *Journal of Strength and Conditioning Research*. Session RPE (sRPE) method.

## Future Work

- Additional sport profiles (American football, swimming, rowing)
- Export to PDF report format
- Web App Manifest for installable PWA support
- Real-team pilot study with prospective injury tracking

---

## Links

- **Live app:** https://aariv.xyz/loadpulse/
- **Demo video:** https://youtu.be/q8RRN8pwp84
- **Source code:** https://github.com/draarivpatel-ui/loadpulse
- **Competition page:** https://aqxanalyticsfive.devpost.com/

---

## License

MIT. See [LICENSE](LICENSE) file.
