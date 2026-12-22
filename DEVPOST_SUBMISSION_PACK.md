# LoadPulse: Devpost Submission Pack

**Competition:** AQX Sports Analytics Data Bowl 5.0
**Project:** LoadPulse: Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench
**Live URL:** https://aariv.xyz/loadpulse/
**Repo URL:** https://github.com/draarivpatel-ui/loadpulse
**Deadline:** January 5, 2027

---

## Short Tagline (60 chars)

Zero-backend athlete workload and injury-risk workbench

---

## Elevator Pitch (280 chars)

LoadPulse puts four sports-science engines in your browser: EWMA and rolling ACWR with coupling-bias visualization, Banister Fitness-Fatigue modeling, a calibrated logistic injury-risk classifier, and a 7-day tapering optimizer. Zero backend, zero CDN, fully offline. 280 unit tests verify every formula.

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
- **Coupling bias chart**: visualizes the difference (coupled minus uncoupled) at every time step, showing exactly how much the coupled ratio understates danger during load spikes.

### 2. Banister Impulse-Response Model

- Fitness: tau1 = 42 days, k1 = 1.0 (slow-decaying positive adaptation)
- Fatigue: tau2 = 7 days, k2 = 2.0 (fast-decaying negative response)
- Readiness = 50 + Fitness - Fatigue
- Dual-curve SVG chart shows the supercompensation effect: readiness peaks after fatigue clears during a taper.

### 3. Logistic Injury-Risk Model with Calibration Validation

- U-shaped logistic model: risk = sigmoid(-2.5 + 3.0 * (ACWR - 1.0)^2)
- Minimum risk at ACWR = 1.0, rising symmetrically for under-training (below 0.8) and over-training (above 1.5)
- **Brier score**: mean squared error of probabilistic predictions
- **ROC-AUC**: discrimination ability computed via trapezoidal rule
- **Precision/Recall/F1** at configurable thresholds (0.3 sensitive, 0.5 balanced, 0.7 specific)
- **Calibration plot**: 10-bin reliability diagram comparing predicted vs observed frequency
- **Four deterministic synthetic seasons**: Varsity Basketball Guard, Soccer Midfielder, Track 800m Sprinter, Baseball Pitcher. Each is 112 days with sport-specific weekly patterns, game-day spikes, deload weeks, and realistic injury labels generated from the risk model.
- **Custom CSV upload**: judges can upload their own athlete logs (date,load,injury,notes format). Template download included.

### 4. Rotation and Tapering Optimizer

- Interactive "What-If Next 7 Days" planner with editable daily loads
- Real-time ACWR projection as loads change
- **Auto-Suggest Taper**: binary-searches optimal daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot
- Targets the middle of the sweet spot when out of range, maintains current ACWR when in range
- Enforces minimum load floor (30% of recent average) to prevent fitness decay
- Validates every plan against hard danger caps (ACWR above 1.5)
- Fitness preservation check: confirms at least 85% of current fitness is retained

### 5. Guided Judge Demo

A 6-step interactive walkthrough covers: (1) welcome and offline architecture, (2) EWMA vs rolling ACWR with coupling bias, (3) Banister Fitness-Fatigue model, (4) injury-risk validation metrics, (5) tapering optimizer, (6) data upload and export. Each step can deep-link to the relevant tab.

---

## Technical Architecture

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Vanilla JS (ES modules) | Zero frameworks, zero build step |
| Charts | Hand-rolled SVG | Interactive tooltips, responsive viewBox |
| Styling | CSS custom properties | Light/dark theme, system preference detection |
| Offline | Service worker (cache-first) | All 14 assets cached on first visit |
| Tests | node:test (built-in) | 280 deterministic unit tests |
| Checks | Custom Node script | Syntax, zero external URLs, .nojekyll |
| Hosting | GitHub Pages / static | .nojekyll for zero-config deployment |

### Zero External Runtime URLs

Verified by `npm run check`: no CDNs, no external fonts, no analytics, no tracking pixels, no third-party APIs. The only URLs in the codebase are W3C XML namespace identifiers (required for SVG) and documentation links in comments.

### Determinism

All computation is pure deterministic JavaScript. The synthetic data generator uses a seeded mulberry32 PRNG. Same inputs always produce byte-identical outputs. This makes every result reproducible and every test reliable.

---

## Testing

**Verified test count: 280 tests, 280 passed, 0 failed, 0 skipped.**

```bash
npm test        # node --test tests/
npm run check   # syntax + zero external URLs + .nojekyll
```

### Test Coverage by Module

| Module | Tests | What Is Verified |
|---|---|---|
| ewma.js | 47 | Decay constants, recurrence relation, coupled vs uncoupled math, coupling bias direction, zone classification boundaries |
| banister.js | 38 | Impulse response decay rates, steady-state convergence, readiness formula, taper supercompensation, normalization |
| injury-risk.js | 62 | Sigmoid properties, U-shaped risk curve, exact Brier scores, exact ROC-AUC values, precision/recall at thresholds, calibration bins |
| csv.js | 48 | Quoted fields, embedded commas, escaped quotes, CRLF/CR line endings, invalid rows, round-trip integrity, template validity |
| optimizer.js | 48 | Projection accuracy, taper constraints (floor, cap, target), plan validation, determinism, fitness preservation |
| datasets.js | 37 | PRNG determinism, uniform distribution, profile integrity, season generation, date consecutiveness, injury label validity |

---

## AI-Assisted Development Disclosure

This project was developed with AI assistance. The analytics engine, user interface, test suite, and documentation were authored collaboratively with an AI coding agent (Mistral Vibe, running on the Mistral platform). All code was reviewed, tested, and verified by the human author before submission. The 280 unit tests were written to independently verify the mathematical correctness of every engine module. All synthetic data is generated by deterministic algorithms written for this project. No AI-generated text, images, or code is presented as human-original work.

---

## What Makes LoadPulse Different

1. **Coupling bias made visible.** Most ACWR tools hide the mathematical coupling problem. LoadPulse shows coupled and uncoupled side by side with a dedicated bias chart, educating coaches about why the choice of formula matters.

2. **Calibration, not just discrimination.** The injury-risk module reports Brier score and calibration bins alongside ROC-AUC, because a model that ranks well but predicts poorly calibrated probabilities is dangerous in practice.

3. **Optimizer with constraints, not just alerts.** The tapering optimizer does not just warn about red-zone athletes. It computes actionable daily load targets that respect fitness preservation floors and hard safety caps.

4. **Judges can bring their own data.** CSV upload and template download mean any judge can test the engine with real athlete logs from their own program.

5. **Truly zero backend.** Not "serverless" or "JAMstack." Zero server. Zero external requests. The service worker makes it work on a airplane with no WiFi.

---

## Future Work

- Additional sport profiles (American football, swimming, rowing)
- Session RPE (sRPE) input mode alongside raw load values
- Mono/acwr dashboard for multi-athlete roster comparison
- Export to PDF report format
- Web App Manifest for installable PWA support

---

## Links

- **Live app:** https://aariv.xyz/loadpulse/
- **Source code:** https://github.com/draarivpatel-ui/loadpulse
- **Competition page:** https://aqxanalyticsfive.devpost.com/

---

## License

MIT
