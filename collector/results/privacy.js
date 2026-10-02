// @ts-check
/**
 * collector/results/privacy.js
 *
 * The work-project rule, ported from weekly_report.py (load_never_projects,
 * normalize_project, normalize_group_project, is_confidential_text,
 * make_project_display_map) so the Results tab hides exactly what the weekly
 * report hides. Work projects are shown only as HIDDEN_PROJECT_LABEL.
 */

import fs from 'node:fs';
import { CONFIDENTIAL_SUBSTRINGS, FALLBACK_NEVER_PROJECTS, HIDDEN_PROJECT_LABEL } from './defaults.js';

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
 * The manifest's neverProjects unioned with the fallback list. A missing or
 * unreadable manifest falls back to the built-in list alone.
 * @param {string} manifestPath
 * @returns {string[]}
 */
export function loadNeverProjects(manifestPath) {
  /** @type {string[]} */
  let fromManifest = [];
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest && Array.isArray(manifest.neverProjects)) {
      fromManifest = manifest.neverProjects.map((e) => String(e));
    }
  } catch {
    // fall back to the built-in list
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const entry of [...fromManifest, ...FALLBACK_NEVER_PROJECTS]) {
    const key = normalizeProject(entry);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}

/**
 * weekly_report.py is_confidential_text.
 * @param {any} value
 * @param {string[]} denyEntries
 * @returns {boolean}
 */
export function isConfidentialText(value, denyEntries) {
  const text = String(value ?? '').trim();
  const normalized = normalizeProject(text);
  for (const entry of denyEntries) {
    const e = normalizeProject(entry);
    if (normalized === e || e.includes(normalized) || normalized.includes(e)) return true;
  }
  const lowered = text.toLowerCase();
  return CONFIDENTIAL_SUBSTRINGS.some((frag) => lowered.includes(frag));
}

/**
 * Builds the project display function for one set of ledger rows: a project
 * is hidden when it, or any spelling of it that normalizes to the same group
 * key, is confidential (weekly_report.py make_project_display_map).
 * @param {Array<{project: string}>} rows
 * @param {string[]} denyEntries
 * @returns {{ display: (raw: string) => string, visibleProjects: string[], hasHidden: boolean }}
 */
export function makeProjectDisplay(rows, denyEntries) {
  /** @type {Map<string, {first: string, confidential: boolean}>} */
  const map = new Map();
  for (const row of rows) {
    const raw = row.project || '(unspecified project)';
    const key = normalizeGroupProject(raw);
    const confidential = isConfidentialText(raw, denyEntries);
    const existing = map.get(key);
    if (!existing) map.set(key, { first: raw, confidential });
    else if (confidential) existing.confidential = true;
  }
  /**
   * @param {string} raw
   * @returns {string}
   */
  const display = (raw) => {
    const r = raw || '(unspecified project)';
    const entry = map.get(normalizeGroupProject(r));
    if ((entry && entry.confidential) || isConfidentialText(r, denyEntries)) return HIDDEN_PROJECT_LABEL;
    return entry ? entry.first : r;
  };
  const visible = [];
  let hasHidden = false;
  for (const { first, confidential } of map.values()) {
    if (confidential) hasHidden = true;
    else visible.push(first);
  }
  visible.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return { display, visibleProjects: visible, hasHidden };
}
