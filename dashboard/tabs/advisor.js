// @ts-check
/**
 * Advisor placeholder — the real advisor (session classification, tier
 * verdicts, savings estimates) is Phase 4. No fake sessions or numbers here;
 * this just explains what's coming, styled with the advisor-card shape but
 * with a neutral (non-verdict) accent so it doesn't imply a status.
 */
export function renderAdvisor(panel) {
  panel.innerHTML = `
    <div class="dash-section">
      <h2 class="dash-section__title">Advisor</h2>
      <p class="dash-section__desc">Tells you when a lighter model would have done the job just as well.</p>
      <div class="ac-card ac-card--placeholder">
        <div class="ac-card__header">
          <span class="ac-card__model-tag">Coming in Phase 4</span>
        </div>
        <div>
          <p class="ac-card__prompt-label">What this will do</p>
          <p class="ac-card__prompt-text">Look back over your Claude and Codex sessions and flag the ones where a cheaper model (Haiku instead of Opus, a Codex mini model instead of Sol) would have handled the work just as well.</p>
        </div>
        <p class="ac-card__reason">Each flagged session will show its first prompt, the reasoning behind the call, and roughly how much of your weekly limit it would have saved. A weekly habits report will summarize the top opportunities. Nothing here yet — this tab will start filling in once that engine is built.</p>
      </div>
    </div>
  `;
}
