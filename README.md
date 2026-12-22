# LoadPulse

Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench

Built for the **AQX Sports Analytics Data Bowl 5.0**.

- **Live app:** https://aariv.xyz/loadpulse/
- **Repository:** https://github.com/draarivpatel-ui/loadpulse
- **Competition:** https://aqxanalyticsfive.devpost.com/

## What It Does

LoadPulse is a zero-backend, offline-first static web app that puts four sports-science analytics engines in the browser:

1. **EWMA and Rolling ACWR** (Acute:Chronic Workload Ratio). Computes the Williams et al. 2017 exponentially weighted moving average ACWR (acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069) alongside coupled and uncoupled rolling 7:28 formulations. A dedicated coupling-bias chart shows how the coupled ratio understates load spikes because the acute window inflates its own denominator.

2. **Banister Impulse-Response Model.** Separates training load into Fitness (tau = 42 days, k1 = 1.0) and Fatigue (tau = 7 days, k2 = 2.0). Daily Readiness = 50 + Fitness - Fatigue. Shows the supercompensation curve that peaks after a taper.

3. **Logistic Injury-Risk Model with Calibration Validation.** A U-shaped logistic model maps ACWR to injury probability. Evaluated with Brier score, ROC-AUC, precision/recall at configurable alert thresholds (0.3, 0.5, 0.7), ROC curve, and 10-bin calibration plot. Four deterministic synthetic multi-sport seasons (Varsity Basketball Guard, Soccer Midfielder, Track 800m Sprinter, Baseball Pitcher) provide test data. Custom CSV upload and template download let judges test their own athlete logs.

4. **Rotation and Tapering Optimizer.** An interactive "What-If Next 7 Days" planner. Adjust any daily load and watch projected ACWR update in real time. Auto-Suggest Taper binary-searches daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot while preserving at least 85% of current fitness. Every plan is validated against hard danger caps.

A 6-step guided judge demo walks through every feature.

## Technical Highlights

- **Zero external runtime dependencies.** No CDNs, no external fonts, no analytics, no tracking. Every asset is same-origin.
- **Offline-first.** A service worker (`sw.js`) caches all assets on first visit. The app works fully offline after that.
- **Pure deterministic engine.** All computation is deterministic JavaScript with zero external dependencies. Same inputs always produce same outputs.
- **Interactive SVG charts.** Hand-rolled SVG with hover tooltips: ACWR danger-zone band chart, Fitness-Fatigue-Readiness dual curve, ROC curve, calibration plot, roster risk matrix, and optimizer projection chart.
- **Light and dark theme.** CSS custom properties with system preference detection and localStorage persistence.
- **Responsive.** Zero horizontal overflow at 390px (mobile) and 1280px (desktop).
- **CSV and JSON export.** Download full analysis reports for offline review.
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format with full edge-case handling (quoted fields, embedded commas, CRLF, invalid rows).

## Project Structure

```
loadpulse-aqx/
├── .nojekyll                  # 0-byte file for GitHub Pages
├── index.html                 # Single-page app shell
├── sw.js                      # Service worker for offline support
├── package.json               # npm test and npm run check scripts
├── css/
│   └── styles.css             # Light/dark editorial theme
├── js/
│   ├── main.js                # App controller
│   ├── engine/
│   │   ├── ewma.js            # EWMA and rolling ACWR
│   │   ├── banister.js        # Fitness-Fatigue model
│   │   ├── injury-risk.js     # Logistic risk + calibration
│   │   ├── datasets.js        # 4 synthetic seasons (seeded PRNG)
│   │   ├── csv.js             # CSV parser and formatter
│   │   └── optimizer.js       # Tapering optimizer
│   ├── charts/
│   │   └── charts.js          # Interactive SVG chart library
│   └── ui/
│       ├── theme.js           # Light/dark toggle
│       ├── demo.js            # 6-step guided demo
│       └── export.js          # CSV/JSON report export
├── tests/
│   ├── ewma.test.js
│   ├── banister.test.js
│   ├── injury-risk.test.js
│   ├── csv.test.js
│   ├── optimizer.test.js
│   └── datasets.test.js
└── scripts/
    └── check.js               # Syntax + zero-external-URL + .nojekyll check
```

## Running Locally

No build step. No install step. Just serve the directory:

```bash
# Option 1: Python
python3 -m http.server 8000

# Option 2: Node
npx serve .

# Option 3: Any static file server
```

Then open `http://localhost:8000` in a browser.

## Tests

```bash
npm test        # Run 280 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 280 tests, 280 passed, 0 failed.**

Tests cover:
- EWMA recurrence relation and decay constants
- Coupled vs uncoupled ACWR math and coupling bias direction
- Banister impulse response and steady-state convergence
- ROC-AUC and Brier score exact values
- CSV parser edge cases (quoted fields, embedded commas, CRLF, invalid rows)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation)
- Synthetic dataset determinism (same seed produces identical output)

## Sports Science References

- Williams, S., et al. (2017). "How do we measure training load?" *British Journal of Sports Medicine*. EWMA ACWR formulation with lambda = 2/(N+1).
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot (0.8 to 1.3) and danger zone (above 1.5).
- Hulin, B. T., et al. (2014). "The acute:chronic workload ratio." *Journal of Science and Medicine in Sport*. Coupled vs uncoupled rolling average formulations.

## AI-Assisted Development Disclosure

This project was developed with AI assistance. The analytics engine, UI, tests, and documentation were authored collaboratively with an AI coding agent (Mistral Vibe). All code was reviewed, tested, and verified by the human author. The 280 unit tests were written to verify mathematical correctness of every engine module. No AI-generated content is presented as human-original work in competition materials.

## License

MIT

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
