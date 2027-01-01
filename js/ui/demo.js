/**
 * 6-Step Guided Judge Demo
 * Walks judges through the key features of LoadPulse.
 */

const DEMO_STEPS = [
  {
    title: 'Who Needs Action First',
    spotlight: true,
    // Built from the live verdict each time, so it always matches the board.
    body: (v) => `<p>LoadPulse ranks the roster and names who to act on first.${v ? ` Right now that is <strong>${v.name}</strong>.` : ''}</p>
      <p>Every number on the board is computed in your browser from daily load logs, and changes when you load a new CSV.</p>`,
    action: null,
  },
  {
    title: 'EWMA vs Rolling ACWR',
    body: `<p>The <strong>Acute:Chronic Workload Ratio</strong> compares short-term (acute, 7-day) load to long-term (chronic, 28-day) load.</p>
           <p>LoadPulse computes three formulations side by side:</p>
           <p>&bull; <strong>EWMA</strong> (Williams et al. 2017): exponentially weighted, responds fastest to spikes.<br>
              &bull; <strong>Coupled 7:28</strong>: rolling average where the chronic window <em>includes</em> the acute days.<br>
              &bull; <strong>Uncoupled 7:28</strong>: rolling average where the windows are fully separate.</p>
           <p>The coupling bias chart (zero-centered) shows the difference between two window definitions: the coupled ratio puts the acute days inside the chronic denominator (pulling the ratio toward 1.0), while the uncoupled ratio keeps the windows fully separate. A negative bias means the coupled number is lower than the uncoupled number on the same day - a difference between window definitions, not a measure of understated or overstated danger.</p>`,
    action: { label: 'Open ACWR Analysis', tab: 'acwr' },
  },
  {
    title: 'Banister Fitness-Fatigue Model',
    body: `<p>The <strong>Banister impulse-response model</strong> separates training load into two components:</p>
           <p>&bull; <strong>Fitness</strong> (&tau;=42 days): slow-decaying positive adaptation.<br>
              &bull; <strong>Fatigue</strong> (&tau;=7 days): fast-decaying negative response.</p>
           <p><strong>Readiness = 50 + Fitness - Fatigue.</strong> When fatigue decays faster than fitness after a taper, readiness peaks on game day. This is the mathematical basis for evidence-based tapering.</p>`,
    action: { label: 'Open Fitness-Fatigue', tab: 'fitness' },
  },
  {
    title: 'Injury-Risk Model Validation',
    body: `<p>LoadPulse compares <strong>two logistic injury-risk models</strong> side by side, operationalizing Impellizzeri et al. (2020)'s critique without overclaiming synthetic performance:</p>
           <p>&bull; <strong>ACWR-Only Baseline</strong>: <code>[1, acwr-1, (acwr-1)^2]</code>.<br>
              &bull; <strong>Multi-Feature Workload Model</strong>: strictly causal <code>[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]</code> using causal 14-day fatigue and Foster (1998) training monotony (mean / SD).</p>
           <p>Both are validated with <strong>Temporal Held-Out</strong> (train post-warm-up days 7-66, test days 67-111) and <strong>Leave-One-Athlete-Out CV</strong> (days 7-111: train on 3 athletes, test on the unseen 4th), reporting exact unmanipulated AUC, Brier score, causal training-prevalence <strong>BSS</strong>, <strong>ECE</strong>, 95% bootstrap CIs, and a dual-model <strong>Reliability Diagram</strong>.</p>
           <p>Synthetic seasons are a reproducible demonstration benchmark with unobserved sleep/recovery noise and non-quadratic thresholds; real-world predictive validity requires uploading real team medical CSVs.</p>`,
    action: { label: 'Open Injury Risk', tab: 'risk' },
  },
  {
    title: '7-Day Load Taper Planner',
    body: `<p>The <strong>What-If planner</strong> projects your next 7 days. Adjust any daily load and watch the projected ACWR update in real time.</p>
           <p>The planner opens on an optimized plan for the athlete on the board. <strong>Auto-Suggest Taper</strong> searches each day's load to bring a red-zone athlete back into the <strong>0.8-1.3 sweet spot</strong> while preserving at least 85% of current fitness. Each day uses the earlier planned loads. A forced cut below the load floor restarts the next ramp from that floor.</p>
           <p>The <strong>Highest Load Within Limits</strong> is driven by transparent load rules only: the upper ACWR bound (projected ACWR &lt;= 1.30), your personal cap (95th percentile of your historical loads), and the pre-spike median after a spike. The 35% day-over-day ramp is suggestion-only smoothing inside Auto-Suggest, not a hard limit. Modeled soreness/complaint probabilities are synthetic, labeled as such, and never drive the cap or the priority ranking in this build. If no tested load meets the limits, LoadPulse says so and calls for rest or recovery.</p>
           <p>Below it, the <strong>Next-7-Day Load Composer</strong> compares a baseline with your adjusted plan. Try <strong>Aggressive Overload</strong>, then <strong>Auto-Optimize to Daily Ceiling</strong>.</p>`,
    action: { label: 'Open Taper Planner', tab: 'optimizer' },
  },
  {
    title: 'Your Data, Your Export',
    body: `<p>Upload your own athlete log as CSV (<code>date,load,injury,notes</code>) or sRPE mode (<code>date,duration_min,rpe,injury,notes</code>, where load = duration &times; RPE per Foster's method), or download the 35-day template to get started.</p>
           <p>Use <strong>Compare Athletes</strong> for head-to-head overlaid ACWR and modeled soreness/complaint probability trajectories (synthetic, experimental) with metric deltas and a plain-language priority action, then export the full analysis (including daily load ceilings) as <strong>CSV</strong> or <strong>JSON</strong>. The service worker caches every asset for full offline use.</p>
           <p><strong>Thank you for judging LoadPulse.</strong> Built with rigorous sports science, zero external dependencies, and a large deterministic unit-test suite. The workload ratio was tested on 74 real competitive runners (CC0) and found to barely predict injury. LoadPulse is honest about that.</p>`,
    action: { label: 'Open Data & Export', tab: 'data' },
  },
];

/**
 * Guided demo controller.
 */
export class GuidedDemo {
  /**
   * @param {(tab: string) => void} onNavigate
   * @param {{highlight?: HTMLElement, getVerdict?: () => object|null}} [opts]
   */
  constructor(onNavigate, { highlight = null, getVerdict = () => null } = {}) {
    this.step = 0;
    this.onNavigate = onNavigate;
    this.highlight = highlight;
    this.getVerdict = getVerdict;
    this.modal = document.getElementById('demo-modal');
    this.titleEl = document.getElementById('demo-title');
    this.bodyEl = document.getElementById('demo-body');
    this.badgeEl = document.getElementById('demo-step-badge');
    this.dotsEl = document.getElementById('demo-dots');
    this.prevBtn = document.getElementById('demo-prev');
    this.nextBtn = document.getElementById('demo-next');
    this.closeBtn = document.getElementById('demo-close');
    this.dialog = this.modal.querySelector('[role="dialog"]');
    this.backdrop = document.getElementById('demo-backdrop');

    this._bind();
    this._renderDots();
  }

  _bind() {
    this.prevBtn.addEventListener('click', () => this.prev());
    this.nextBtn.addEventListener('click', () => this.next());
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', () => this.close());
    document.addEventListener('keydown', (e) => {
      if (this.modal.hidden) return;
      if (e.key === 'Escape') this.close();
      if (e.key === 'ArrowRight') this.next();
      if (e.key === 'ArrowLeft') this.prev();
    });
  }

  _renderDots() {
    this.dotsEl.innerHTML = '';
    for (let i = 0; i < DEMO_STEPS.length; i++) {
      const dot = document.createElement('span');
      dot.className = 'demo-dot' + (i === this.step ? ' active' : '');
      this.dotsEl.appendChild(dot);
    }
  }

  _render() {
    const s = DEMO_STEPS[this.step];
    this.badgeEl.textContent = `Step ${this.step + 1} of ${DEMO_STEPS.length}`;
    this.titleEl.textContent = s.title;
    this._setSpotlight(Boolean(s.spotlight));
    let html = typeof s.body === 'function' ? s.body(this.getVerdict()) : s.body;
    if (s.action) {
      html += `<br><button class="btn btn-outline demo-action-btn" data-tab="${s.action.tab}" type="button">${s.action.label}</button>`;
    }
    this.bodyEl.innerHTML = html;

    const actionBtn = this.bodyEl.querySelector('.demo-action-btn');
    if (actionBtn) {
      actionBtn.addEventListener('click', () => {
        const tab = actionBtn.getAttribute('data-tab');
        this.cancel();
        if (typeof this.onNavigate === 'function') this.onNavigate(tab);
      });
    }

    this.prevBtn.disabled = this.step === 0;
    this.prevBtn.style.opacity = this.step === 0 ? '0.4' : '1';
    this.nextBtn.textContent = this.step === DEMO_STEPS.length - 1 ? 'Finish' : 'Next';
    this._renderDots();
  }

  /** Dock the dialog and ring the live board so both stay readable. */
  _setSpotlight(on) {
    this.modal.classList.toggle('spotlight', on);
    this.highlight?.classList.toggle('demo-highlight', on);
    this._dock();
  }

  /**
   * Place the walkthrough panel in page flow directly below the sideline
   * board whenever the board is on screen, so the panel and the board can
   * never overlap at any viewport width, on any step. When the board is not
   * visible the panel returns to its home spot after <main> and behaves as
   * a fixed centered dialog again.
   */
  _dock() {
    const board = this.highlight;
    const boardVisible = !this.modal.hidden && Boolean(board) && board.getClientRects().length > 0;
    const anchor = boardVisible ? board : document.getElementById('main');
    if (!anchor) return;
    if (this.modal.previousElementSibling !== anchor) {
      const hadFocus = this.modal.contains(document.activeElement);
      anchor.insertAdjacentElement('afterend', this.modal);
      if (hadFocus) this.nextBtn.focus({ preventScroll: true });
    }
    this.modal.classList.toggle('docked', boardVisible);
    board?.classList.toggle('demo-docked', boardVisible);
    this.dialog.setAttribute('aria-modal', boardVisible ? 'false' : 'true');
  }

  open() {
    this.step = 0;
    this.modal.hidden = false;
    this._render();
    // v25 (P2-3): bring the dialog title into view on small phone viewports
    // (320x640 / 390x844) instead of scrolling to the page top, which left
    // the step-1 dialog below the fold.
    this._ensureTitleVisible();
    this.nextBtn.focus({ preventScroll: true });
  }

  /** Scroll the dialog title fully into view with a small margin (v25, P2-3).
   *  block:'nearest' alone can leave the title fractionally below the fold on
   *  short viewports, so measure and correct with an instant scroll. */
  _ensureTitleVisible() {
    if (this.modal.hidden || !this.titleEl) return;
    this.titleEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    const margin = 16;
    const r = this.titleEl.getBoundingClientRect();
    let delta = 0;
    if (r.bottom > window.innerHeight - margin) delta = r.bottom - window.innerHeight + margin;
    else if (r.top < margin) delta = r.top - margin;
    if (delta !== 0) window.scrollBy({ top: delta, left: 0, behavior: 'auto' });
  }

  /** End the tour without moving focus: the user has navigated elsewhere. */
  cancel() {
    this.modal.hidden = true;
    this._setSpotlight(false);
  }

  close() {
    this.cancel();
    document.getElementById('demo-btn')?.focus({ preventScroll: true });
  }

  next() {
    if (this.step < DEMO_STEPS.length - 1) {
      this.step++;
      this._render();
      this._ensureTitleVisible();
    } else {
      this.close();
    }
  }

  prev() {
    if (this.step > 0) {
      this.step--;
      this._render();
      this._ensureTitleVisible();
    }
  }
}
