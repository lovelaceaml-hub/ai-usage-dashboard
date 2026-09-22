// @ts-check
/**
 * Lane Planner small helpers (plan ids, slugs, dates, element builder,
 * live-region announcements). Moved verbatim from app.js by the app.js
 * split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 */
// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'plan';
}

function basenameOf(pathStr) {
  const parts = String(pathStr || '').split('/');
  return parts[parts.length - 1] || String(pathStr || '');
}

/**
 * Extracts the plan id a `PLAN-<id>.md` path's own filename carries
 * ("lane-planner-wave2" from ".../PLAN-lane-planner-wave2.md"), or null
 * when `pathStr` does not end in that exact filename shape. Used by
 * loadPlanIntoBoard (wave 2 finding H-A, 2026-09-06 completion review)
 * to import the real plan id a loaded file was named with, rather than
 * leaving state.planId at whatever untouched default the session
 * started with.
 */
function planIdFromPath(pathStr) {
  const match = /^PLAN-(.+)\.md$/.exec(basenameOf(pathStr));
  return match ? match[1] : null;
}

const PLAN_TEXT_ID_SEGMENT = '[a-z0-9][a-z0-9-]*';

/**
 * Extracts the plan id a plan file's own text records, so an imported
 * file's real record tree, not a guess derived from its filename, drives
 * the Write dialog (finding M1, round 3 completion review: planIdFromPath
 * derives an id from the file name alone, so a file named
 * "PLAN-lane-planner-wave2.md" yields "lane-planner-wave2" even when the
 * plan's real record tree is "2026-09-06-lane-planner-wave2" - a
 * different id, since the run tree is stamped with the date the plan was
 * written rather than named after the file).
 *
 * Round 4 finding M1 (2026-09-06 completion review): this doc comment
 * used to describe a three-way "explicit statement, then INDEX.md
 * reference, then lanes/ Record file reference" search that the code
 * below never actually implemented (the third and second cases were
 * always one and the same generic count, not two separately tried
 * patterns). What the code actually tries, in order:
 *
 * 1. A line anchored field - "Plan id: <id>" or "Record tree:
 *    .../runs/<id>" - whichever appears first in the text; either one
 *    wins outright the moment it names a valid id.
 * 2. Absent either field, the `docs/runs/<id>/` run tree this plan
 *    cites the most times anywhere in its text (every lane's own "Read
 *    first" line, its Kickoff section, and its Record file pointer all
 *    cite the same real id repeatedly, so counting occurrences finds it
 *    even when the plan never states an id outright, and is robust to
 *    an occasional reference to some other plan's tree for a ruling or
 *    research note).
 *
 * Returns null when neither field is present and no `docs/runs/<id>/`
 * reference appears anywhere in `text`, so the caller falls back to the
 * file's own name (see planIdFromPath) - the only source for a plan
 * that predates all of these conventions, or a hand written smoke-test
 * fixture with none of them.
 */
function planIdFromPlanText(text) {
  const str = typeof text === 'string' ? text : '';
  if (!str) return null;
  // A line-anchored field wins ("Plan id: <id>", "Plan ID: <id>", or
  // "Record tree: .../runs/<id>"); free prose such as "the plan id comes
  // from" must never match, which is why the field form needs the colon.
  const field = new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?plan id(?:\\*\\*)?\\s*:\\s*\`?(${PLAN_TEXT_ID_SEGMENT})\`?`, 'im').exec(str);
  if (field && validatePlanId(field[1])) return field[1];
  const recordTree = new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?record tree(?:\\*\\*)?\\s*:[^\\n]*?/runs/(${PLAN_TEXT_ID_SEGMENT})(?:/|\\s|$)`, 'im').exec(str);
  if (recordTree && validatePlanId(recordTree[1])) return recordTree[1];
  // Otherwise the run tree this plan cites most often. A plan may point at
  // another plan's tree for a ruling or research note, but its own tree is
  // the one it names for INDEX.md, lanes/, orders/, and logs/.
  const counts = new Map();
  const re = new RegExp(`docs/runs/(${PLAN_TEXT_ID_SEGMENT})/`, 'g');
  let m;
  while ((m = re.exec(str)) !== null) {
    if (!validatePlanId(m[1])) continue;
    counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) { best = id; bestCount = count; }
  }
  return best;
}

function todayStamp() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
const PLAN_ID_HELP = 'Plan id must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens, 3 to 80 characters long.';
function validatePlanId(id) {
  return PLAN_ID_RE.test(String(id || ''));
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const child of children || []) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function announce(message) {
  const region = document.getElementById('warnings-live-region');
  if (region) region.textContent = message;
}

export { PLAN_ID_HELP, announce, basenameOf, el, planIdFromPath, planIdFromPlanText, slugify, todayStamp, validatePlanId };
