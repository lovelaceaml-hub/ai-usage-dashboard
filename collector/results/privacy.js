// @ts-check
/**
 * collector/results/privacy.js
 *
 * Project names for the Results tab. Anthony decided on 2026-10-02 that no
 * project is hidden ("dont hide anything"), so this only groups spellings of
 * the same project the way weekly_report.py does (normalize_project,
 * normalize_group_project) and shows the first spelling seen.
 */

/**
 * @param {any} value
 * @returns {string}
 */
export function normalizeProject(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^\d+\.\s+/, '');
}

/**
 * @param {any} value
 * @returns {string}
 */
export function normalizeGroupProject(value) {
  return normalizeProject(value).replace(/[ _]+/g, '-').replace(/-+/g, '-');
}

/**
 * Builds the project display function for one set of ledger rows.
 * @param {Array<{project: string}>} rows
 * @returns {{ display: (raw: string) => string, visibleProjects: string[] }}
 */
export function makeProjectDisplay(rows) {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const row of rows) {
    const raw = row.project || '(unspecified project)';
    const key = normalizeGroupProject(raw);
    if (!map.has(key)) map.set(key, raw);
  }
  /**
   * @param {string} raw
   * @returns {string}
   */
  const display = (raw) => {
    const r = raw || '(unspecified project)';
    return map.get(normalizeGroupProject(r)) ?? r;
  };
  const visible = [...map.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return { display, visibleProjects: visible };
}
