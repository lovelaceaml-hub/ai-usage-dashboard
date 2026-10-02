// @ts-check
/**
 * collector/results/ledger.js
 *
 * Reads the orchestrator ledger (one row per helper dispatch) and applies the
 * plan's Definitions: dedupe, skip rules, job type, outcome and family.
 *
 * parseLedgerCsv, mapRoleToJobType and mapOutcome are ported from the retired
 * AI Project Operating System (runtime/imports/ledger-csv.mjs); the dedupe and
 * family rules are ported from /Users/anthony/Projects/scripts/weekly_report.py
 * (read_ledger, family_id) so both reports count the same rows.
 */

/**
 * Parse an RFC 4180 CSV string into a header and row objects. Handles quoted
 * fields, embedded commas and newlines, doubled quotes, a BOM, and short rows.
 * @param {string} text
 * @returns {{header: string[], rows: Array<Record<string, string>>}}
 */
export function parseLedgerCsv(text) {
  if (typeof text !== 'string') throw new Error('CSV content must be a string');
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && input[i + 1] === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      currentField += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < len && input[i + 1] === '\n') i++;
      currentRow.push(currentField);
      currentField = '';
      rows.push(currentRow);
      currentRow = [];
      i++;
      continue;
    }
    currentField += ch;
    i++;
  }
  if (currentField !== '' || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  while (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
  }
  if (rows.length === 0) return { header: [], rows: [] };

  const header = rows[0].map((h) => h.trim());
  /** @type {Array<Record<string, string>>} */
  const parsed = [];
  for (let r = 1; r < rows.length; r++) {
    const raw = rows[r];
    if (raw.length === 1 && raw[0] === '') continue;
    /** @type {Record<string, string>} */
    const obj = {};
    for (let c = 0; c < header.length; c++) obj[header[c]] = c < raw.length ? raw[c] : '';
    parsed.push(obj);
  }
  return { header, rows: parsed };
}

/**
 * Old role names some ledger rows still carry (weekly_report.py ROLE_MAP),
 * plus "reviewer" (coordinator ruling R5). "hygiene" stays other.
 */
const ROLE_ALIASES = {
  luna: 'executor',
  sol: 'critic',
  terra: 'independent-reviewer',
  reviewer: 'independent-reviewer',
};

/**
 * Lowercased, trimmed role with the legacy aliases applied.
 * @param {string} role
 * @returns {string}
 */
export function normalizeRole(role) {
  const r = String(role || '').trim().toLowerCase().replace(/^role-/, '');
  return /** @type {Record<string,string>} */ (ROLE_ALIASES)[r] || r;
}

/**
 * Job type from role (plan Definitions).
 * @param {string} role
 * @returns {'build'|'review'|'explore'|'docs'|'other'}
 */
export function mapRoleToJobType(role) {
  switch (normalizeRole(role)) {
    case 'executor':
      return 'build';
    case 'independent-reviewer':
    case 'critic':
    case 'document-fact-reviewer':
      return 'review';
    case 'explorer':
      return 'explore';
    case 'doc-writer':
      return 'docs';
    default:
      return 'other';
  }
}

/**
 * Outcome (plan Definitions; "ok" is a pass per ruling R5). An outcome outside the plan's list is counted
 * as a fail and marked `inferred`, as the retired AI OS mapOutcome did.
 * @param {string} raw
 * @returns {{outcome: 'pass'|'fail'|'blocked', inferred: boolean}}
 */
export function mapOutcome(raw) {
  const o = String(raw || '').trim().toLowerCase();
  if (o === 'pass' || o === 'success' || o === 'landed' || o === 'ok') return { outcome: 'pass', inferred: false };
  if (o === 'fail' || o === 'expected-timeout' || o === 'partial') return { outcome: 'fail', inferred: false };
  if (o === 'blocked') return { outcome: 'blocked', inferred: false };
  return { outcome: 'fail', inferred: true };
}

/**
 * weekly_report.py family_id: strip a retry suffix (-resume, -resume2, -r2).
 * @param {string} dispatchId
 * @returns {string}
 */
export function familyId(dispatchId) {
  return cleanCell(dispatchId).replace(/-(?:resume\d*|r\d+)$/i, '');
}

/**
 * weekly_report.py clean_cell.
 * @param {any} value
 * @returns {string}
 */
export function cleanCell(value) {
  if (value == null) return '';
  return String(value).replace(/[\r\n]/g, ' ').trim();
}

/**
 * Parse an ISO timestamp the way weekly_report.py does: a value with no zone
 * is UTC. Returns NaN when unparseable.
 * @param {string} value
 * @returns {number} epoch ms
 */
export function parseTimestamp(value) {
  let text = String(value || '').trim();
  if (!text) return NaN;
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return NaN;
  const hasTime = text.length > 10;
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  if (hasTime && !hasZone) text += 'Z';
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * A numeric cell (commas allowed). Returns null when empty or unparseable.
 * @param {any} value
 * @returns {number|null}
 */
export function parseNumber(value) {
  const text = String(value ?? '').trim().replace(/,/g, '');
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Effort values that mean "not recorded". */
const EFFORT_NOT_RECORDED = new Set(['', 'none', 'n/a', 'na', 'null', 'unknown', 'inherited', '-', 'not-recorded', 'not recorded']);

/**
 * @param {string} model lowercased model
 * @returns {boolean}
 */
function isSkippedModel(model) {
  return model === '' || model === 'none' || model === 'not-recorded' || model === 'stub' || model.startsWith('stub-');
}

/**
 * @typedef {object} LedgerJob
 * @property {number} index        row position in the file (0-based, data rows only)
 * @property {number} ts           epoch ms
 * @property {string} dispatchId
 * @property {string} family
 * @property {number} attempt      1 when not recorded (ruling R5)
 * @property {string} project      raw project text
 * @property {string} role         normalized role
 * @property {string} jobType
 * @property {string} model        lowercased model
 * @property {string|null} effort  lowercased effort, null when not recorded
 * @property {'pass'|'fail'|'blocked'} outcome
 * @property {boolean} outcomeInferred
 * @property {number|null} durationS   null when not recorded
 * @property {number|null} totalTokens null when not recorded
 * @property {string} threadId
 * @property {string|null} skipReason  null when the row counts as a job
 * @property {Record<string,string>} raw  the row's CSV cells (token breakdown)
 */

/**
 * Read ledger text into deduped rows. Every row that survives dedupe is
 * returned; rows the skip rules remove carry a `skipReason` so callers can
 * window them before counting `skippedRows`.
 * @param {string} text
 * @returns {{ jobs: LedgerJob[], malformed: number, totalRows: number }}
 */
export function readLedgerText(text) {
  const { rows } = parseLedgerCsv(text);
  /** @type {LedgerJob[]} */
  const parsed = [];
  let malformed = 0;
  rows.forEach((row, index) => {
    const ts = parseTimestamp(row.timestamp_utc);
    if (!Number.isFinite(ts)) {
      malformed++;
      return;
    }
    // A row shifted one column (a thread id sitting in duration_s, every later
    // field off by one) would misread every token count, so it is malformed.
    const durationCell = cleanCell(row.duration_s);
    if (durationCell && parseNumber(durationCell) == null) {
      malformed++;
      return;
    }
    const attemptNum = parseNumber(row.attempt);
    // A blank attempt is attempt 1 (ruling R5).
    const attempt = attemptNum == null ? 1 : Math.trunc(attemptNum);
    const model = cleanCell(row.model).toLowerCase();
    const role = normalizeRole(row.role);
    const rawOutcome = cleanCell(row.outcome).toLowerCase();
    const effortRaw = cleanCell(row.effort).toLowerCase();
    const duration = parseNumber(row.duration_s);
    const tokens = parseNumber(row.total_tokens);
    const { outcome, inferred } = mapOutcome(rawOutcome);

    /** @type {string|null} */
    let skipReason = null;
    if (isSkippedModel(model)) skipReason = 'model';
    else if (role === 'none' || role === 'stub') skipReason = 'role';
    else if (rawOutcome === 'setup' || rawOutcome === 'running') skipReason = 'outcome';

    parsed.push({
      index,
      ts,
      dispatchId: cleanCell(row.dispatch_id),
      family: familyId(row.dispatch_id),
      attempt,
      project: cleanCell(row.project),
      role,
      jobType: mapRoleToJobType(role),
      model,
      effort: EFFORT_NOT_RECORDED.has(effortRaw) ? null : effortRaw,
      outcome,
      outcomeInferred: inferred,
      durationS: duration != null && duration > 0 ? duration : null,
      totalTokens: tokens != null && tokens > 0 ? tokens : null,
      threadId: cleanCell(row.thread_id),
      skipReason,
      raw: row,
    });
  });

  // Dedupe: keep the last row per dispatch_id and attempt. Rows without a
  // dispatch_id are kept as they are (weekly_report.py read_ledger).
  /** @type {Map<string, number>} */
  const last = new Map();
  parsed.forEach((job, i) => {
    if (job.dispatchId) last.set(`${job.dispatchId}\u0000${job.attempt}`, i);
  });
  const jobs = parsed.filter(
    (job, i) => !job.dispatchId || last.get(`${job.dispatchId}\u0000${job.attempt}`) === i
  );
  return { jobs, malformed, totalRows: rows.length };
}

/**
 * Provider for a ledger model name (ported deriveProvider; Gemini runs through
 * Antigravity, whose weights live under the `gemini` key of modelWeights).
 * @param {string} model
 * @returns {'claude'|'codex'|'antigravity'|'unknown'}
 */
export function providerForModel(model) {
  const m = String(model || '').trim().toLowerCase();
  if (m.startsWith('gpt-') || m.includes('codex')) return 'codex';
  if (m.startsWith('claude-') || /sonnet|opus|haiku|fable/.test(m)) return 'claude';
  if (m.startsWith('gemini-')) return 'antigravity';
  return 'unknown';
}
