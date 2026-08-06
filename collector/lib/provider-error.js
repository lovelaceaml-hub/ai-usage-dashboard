/**
 * provider-error.js
 *
 * Every provider (claude.js, codex.js, gemini.js) throws this instead of a bare Error so
 * the daemon can react to *why* a call failed without parsing message strings:
 *   - "auth"         -> token missing/expired. We never refresh it ourselves (the owning
 *                        CLI does); the caller marks the provider stale and retries later.
 *   - "rate_limited"  -> caller should back off, honoring retryAfterSec if present.
 *   - "network"       -> transient fetch/DNS/HTTP failure; safe to retry on the normal poll.
 *   - "format"        -> the response/file didn't look like what we expected; surfaced so
 *                        the daemon can log it distinctly from a network blip.
 */
export class ProviderError extends Error {
  /**
   * @param {"auth"|"rate_limited"|"network"|"format"} kind
   * @param {string} message
   * @param {{retryAfterSec?: number, credentialsUnreadable?: boolean}} [opts]
   */
  constructor(kind, message, { retryAfterSec, credentialsUnreadable } = {}) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    if (retryAfterSec != null) {
      this.retryAfterSec = retryAfterSec;
    }
    // An "auth" failure where there is no stored login to expire in the first place: the
    // credentials are somewhere this process cannot read, not broken. Signing in again
    // would not help, so nothing should tell the user to.
    if (credentialsUnreadable != null) {
      this.credentialsUnreadable = credentialsUnreadable;
    }
  }
}
