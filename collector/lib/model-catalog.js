// @ts-check
/**
 * The user-facing model catalog. Raw provider ids stay in the database; this
 * module is the single collector-side place that decides how known Codex ids
 * are named and ordered in status.json and the API.
 */

// Current models first (the Lane Planner's cards, dashboard/lane-planner/catalog.js,
// 2026-10-06), then the older ids kept so past usage keeps its own named row.
export const CODEX_MODEL_CATALOG = Object.freeze([
  Object.freeze({ id: 'gpt-6-luna', label: 'GPT-6 Luna' }),
  Object.freeze({ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }),
  Object.freeze({ id: 'gpt-6-astra', label: 'GPT-6 Astra' }),
  Object.freeze({ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }),
  Object.freeze({ id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' }),
  Object.freeze({ id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' }),
  Object.freeze({ id: 'gpt-5.5', label: 'GPT-5.5' }),
  Object.freeze({ id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }),
  Object.freeze({ id: 'gpt-5.3-codex-spark', label: 'GPT-5.3 Codex Spark' }),
  Object.freeze({ id: 'codex-auto-review', label: 'Internal auto review' }),
]);

const CODEX_LABELS = new Map(CODEX_MODEL_CATALOG.map((entry) => [entry.id, entry.label]));

/**
 * Human-readable label for a raw model id. Known Codex ids use the explicit
 * official catalog labels; other providers retain the existing friendly-name
 * behavior so new Claude/Gemini ids remain visible instead of disappearing.
 * @param {string|null|undefined} key
 * @returns {string}
 */
export function formatModelName(key) {
  if (!key || key === 'unknown') return 'Unknown model';
  if (CODEX_LABELS.has(key)) return CODEX_LABELS.get(key);

  let s = String(key);
  if (s.startsWith('claude-')) s = s.slice('claude-'.length);
  else if (s.startsWith('codex-')) s = s.slice('codex-'.length);
  else s = s.replace(/^gpt-/, 'GPT-');
  s = s.replace(/-\d{8,}$/, '');
  s = s.replace(/^(GPT-\d+(?:\.\d+)?)-(.+)$/, '$1 $2');
  s = s.replace(/-(\d+)-(\d+)$/, ' $1.$2');
  s = s.replace(/-(\d+)$/, ' $1');
  const gptPrefix = s.match(/^GPT-\d+(?:\.\d+)?\b/)?.[0] || '';
  const words = s
    .replace(gptPrefix, '')
    .split(/[\s-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return gptPrefix ? `${gptPrefix}${words ? ` ${words}` : ''}` : words;
}

/** @param {string} id */
export function isKnownCodexModel(id) {
  return CODEX_LABELS.has(id);
}

/** @returns {ReadonlyArray<{id:string,label:string}>} */
export function codexModelCatalog() {
  return CODEX_MODEL_CATALOG;
}
