// @ts-check
/**
 * Lane Planner focus preservation across re-renders, the API error
 * banner and the copy helper. Moved verbatim from app.js by the app.js
 * split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 */
import { PRESETS } from './catalog.js';
import { announce } from './util.js';

// ---------------------------------------------------------------------
// Focus preservation across a re-render
// ---------------------------------------------------------------------

/** Every element that a re-render might destroy and recreate (a tray card, a
 * slot, its remove/effort/stepper controls, a "Keep anyway" button) carries
 * a stable `data-focus-key` attribute, built from a model id, a slot uid, or
 * a role name rather than anything positional. renderTray()/renderBoard()
 * each read this before clearing their own container's innerHTML and
 * restore it onto the equivalent freshly built element afterward, so a
 * keyboard user's focus never silently drops to <body>. */
function currentFocusKey() {
  const active = document.activeElement;
  if (!active || active === document.body || typeof active.getAttribute !== 'function') return null;
  return active.getAttribute('data-focus-key');
}

/** Single-step "next more general fallback key" for one focus key shape
 * (F2). Returns the shape's own immediate ancestor key, or a
 * `role-column:<role>` pseudo-key once the ancestor chain bottoms out at
 * a whole slot's own key (resolveFocusKey below expands that
 * pseudo-key into a real one), or `null` for a key shape with no known
 * ancestor (e.g. a model tray card, or an already-role-level key). Pure
 * string matching only - no DOM, no state - so resolveFocusKey stays a
 * pure function of "the key we wanted" and "the keys that exist now". */
/** The preset row's own Load key(s) (see toggleLayoutsMenu), excluded
 * from "the next remaining saved layout" search in resolveFocusKey's
 * 'layouts-next-load' handling below - a built in preset is never a
 * "saved" layout. */
const PRESET_LOAD_KEYS = new Set(PRESETS.map((p) => `layouts-load:${p.id}`));

function focusKeyAncestorOf(key) {
  // Keep anyway's own button disappears the moment it is clicked
  // (renderWarningBadges swaps it for static "(kept)" text): the
  // coordinator's 2026-09-06 ruling sends focus straight to that
  // warning's own slot box. The "Use fallback" swap button behaves the
  // same way when swapping models resolves the warning.
  let m = /^(?:keep|fallback-swap):(.+):[^:]+$/.exec(key);
  if (m) return `slot:${m[1]}`;

  // A slot's own nested field (title, effort, owned paths, remove
  // button, the fallback model/effort pair, or the agents note) losing
  // its key means the slot itself is what changed shape or was rebuilt;
  // its own outer box survives every such re-render.
  m = /^slot-(?:remove|title|effort|paths|fallback-model|fallback-effort|agents):(.+)$/.exec(key);
  if (m) return `slot:${m[1]}`;

  // A writer's nested reviewer box losing its key falls back to that
  // writer's own outer slot box.
  m = /^slot:(.+):reviewer$/.exec(key);
  if (m) return `slot:${m[1]}`;

  // A whole role slot's own key (critic/writer/researcher) has nothing
  // narrower left to try: the slot itself is gone (removed by the "-"
  // stepper, or by "every slot filled" confirm-and-discard). Hand off to
  // the role column's own always-present anchors.
  m = /^slot:slot-(critic|writer|researcher)-\d+$/.exec(key);
  if (m) return `role-column:${m[1]}`;

  // Removing a column's last slot leaves that column at zero, which
  // disables its own Remove stepper (see renderColumn: `disabled:
  // list.length === 0`) - restoreFocus treats a disabled control as not
  // present at all (see its own comment), so the Remove stepper itself
  // needs a next step too: its column's always-enabled Add stepper.
  m = /^stepper-remove:(critic|writer|researcher)$/.exec(key);
  if (m) return `stepper-add:${m[1]}`;

  // Layouts panel rows (2026-09-06 second landing review finding). A
  // deleted saved layout's own Delete button losing its key hands off
  // to a pseudo-key resolveFocusKey expands into "the next remaining
  // saved layout's Load key, in list order" (falling through to
  // layouts-save when none remain) - that needs to search presentKeys,
  // not just rewrite the key string, so it cannot be a plain mapping
  // the way every other case here is.
  m = /^layouts-delete:(.+)$/.exec(key);
  if (m) return 'layouts-next-load';

  // A saved layout's own Load key (or the built in preset's) losing its
  // key means that row is gone entirely: the always-present Save
  // current as... row is the next best anchor.
  m = /^layouts-load:(.+)$/.exec(key);
  if (m) return 'layouts-save';

  // Save current as... itself losing its key (the whole Layouts panel
  // closed, e.g. after a Load) hands off to the persistent toggle
  // button that opens/closes the panel.
  if (key === 'layouts-save') return 'layouts-toggle';

  // Team cards are removed as whole records. Any focused team control must
  // move to the next surviving team's first control, then to Add team.
  if (/^team-[^:]+:/.test(key)) {
    return 'teams-next-card';
  }

  return null;
}

/** Pure resolver behind restoreFocus's F2 fallback: given the focus key
 * a re-render was asked to restore and the set of focus keys actually
 * present in the freshly rendered DOM, walks progressively more general
 * ancestors (focusKeyAncestorOf) until one survives. `presentKeys` may
 * be a Set or a plain array. A `role-column:<role>` step (produced once
 * a whole slot's own key is gone) tries another surviving slot in that
 * same role column first, then that column's Add stepper, then its
 * Remove stepper - both steppers always exist once that column has
 * rendered at all, so this only ever returns null when `presentKeys` is
 * empty or the starting key's shape is not one this function
 * recognizes. Kept dependency free (no DOM, no module state) so it is
 * directly unit testable as a pure function of two plain values. */
export function resolveFocusKey(key, presentKeys) {
  if (!key) return null;
  const keySet = presentKeys instanceof Set ? presentKeys : new Set(presentKeys || []);
  const has = (k) => keySet.has(k);

  let candidate = key;
  const seen = new Set();
  while (candidate && !seen.has(candidate)) {
    seen.add(candidate);
    const roleMatch = /^role-column:(critic|writer|researcher)$/.exec(candidate);
    if (roleMatch) {
      const role = roleMatch[1];
      const slotKeyRe = new RegExp(`^slot:slot-${role}-\\d+$`);
      for (const k of keySet) {
        if (slotKeyRe.test(k)) return k;
      }
      if (has(`stepper-add:${role}`)) return `stepper-add:${role}`;
      if (has(`stepper-remove:${role}`)) return `stepper-remove:${role}`;
      return null;
    }
    // 'layouts-next-load': the first surviving saved layout's Load key,
    // in list order (presentKeys preserves DOM/list order - see
    // restoreFocus, which builds it from a document-order
    // querySelectorAll), excluding the built in preset's own Load key.
    // Falls through to layouts-save (checked on the loop's next turn)
    // when no saved layout survives.
    if (candidate === 'layouts-next-load') {
      for (const k of keySet) {
        if (/^layouts-load:/.test(k) && !PRESET_LOAD_KEYS.has(k)) return k;
      }
      candidate = 'layouts-save';
      continue;
    }
    if (candidate === 'teams-next-card') {
      for (const k of keySet) {
        if (/^team-name:/.test(k)) return k;
      }
      if (has('add-team')) return 'add-team';
      candidate = null;
      continue;
    }
    if (has(candidate)) return candidate;
    candidate = focusKeyAncestorOf(candidate);
  }
  return null;
}

function restoreFocus(key) {
  if (!key) return;
  const elements = document.querySelectorAll('[data-focus-key]');
  const byKey = new Map();
  const presentKeys = new Set();
  for (const el of elements) {
    // A disabled control (e.g. the "-" stepper once its column reaches
    // zero slots, or F5's disabled Owned paths field) cannot actually
    // take focus in a real browser: treating it as "not present" here,
    // rather than as a surviving exact match, is what makes
    // resolveFocusKey's fallback chain actually kick in for it instead
    // of silently no-op-focusing an unfocusable element and dropping
    // focus to <body>.
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) continue;
    const k = el.getAttribute('data-focus-key');
    presentKeys.add(k);
    if (!byKey.has(k)) byKey.set(k, el);
  }
  const resolvedKey = resolveFocusKey(key, presentKeys);
  if (!resolvedKey) return;
  const target = byKey.get(resolvedKey);
  if (target && typeof target.focus === 'function') target.focus();
}

/** Shows a visible, non-dismissed-by-itself error banner in the page. Used
 * for every real (non-mock) API failure: the mock never fabricates success,
 * and outside ?mock=1 there is no fallback data, so a failed call must be
 * visible rather than silently ignored. */
function showApiError(message) {
  const banner = document.getElementById('api-error-banner');
  if (banner) {
    banner.textContent = message;
    banner.removeAttribute('hidden');
  }
  announce(message);
}
function clearApiError() {
  const banner = document.getElementById('api-error-banner');
  if (banner) banner.setAttribute('hidden', '');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

export { clearApiError, copyText, currentFocusKey, restoreFocus, showApiError };
