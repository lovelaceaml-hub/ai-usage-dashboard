// @ts-check
/**
 * collector/lib/keychain-dump.js
 *
 * Reads `security dump-keychain` output (attributes only, no secrets) into
 * { service, account } pairs. Shared by the collector and
 * scripts/keychain-candidates.mjs, so the two can never disagree about which
 * entries exist. The 2026-08-07 duplicate-item outage had to be fixed in both.
 *
 * Pairs, not bare service names: a service name is not unique. Claude Code keeps
 * per-profile entries suffixed with a hash, and more than one account can sit
 * under one service name.
 */

/**
 * @param {string} dump  Output of `security dump-keychain`.
 * @param {string} prefix  Only services starting with this are returned.
 * @returns {Array<{ service: string, account: string|null }>}
 */
export function parseKeychainDump(dump, prefix) {
  const unescape = (/** @type {string} */ s) => s.replace(/\\(.)/g, '$1');
  const entries = [];
  const seen = new Set();
  // One item per "keychain: ..." block; svce and acct must pair within a block.
  for (const block of dump.split(/^keychain: /m)) {
    const svce = /"svce"<blob>="((?:[^"\\]|\\.)*)"/.exec(block);
    if (!svce) continue;
    const service = unescape(svce[1]);
    if (!service.startsWith(prefix)) continue;
    const acct = /"acct"<blob>="((?:[^"\\]|\\.)*)"/.exec(block);
    const account = acct ? unescape(acct[1]) : null;
    const key = `${service}\u0000${account ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ service, account });
  }
  return entries;
}
