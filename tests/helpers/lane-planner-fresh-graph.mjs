// @ts-check
// Test-only module resolve hook for the Lane Planner app.js split
// (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md, Interfaces, "Test isolation").
//
// tests/lane-planner-page.test.js imports app.js under a fresh `?t=` query
// so every test gets untouched module state. Once app.js's code lives in
// several modules, that query alone would re-run only app.js and share
// state.js (and every other split module) across tests. This hook copies
// the importing module's `?t=` onto every split module it imports, and
// onto nothing else, so each fresh app.js gets a complete fresh copy of
// the split module graph while the six sibling modules that lived beside
// app.js before the split (catalog, dialogs, generator, rules, run-view,
// team-chart) stay shared across tests exactly as they were.
//
// The split module names come from the destination manifest
// (scripts/check-lane-planner-split.manifest.json), app.js included,
// because board.js and the other cycle members import app.js back.
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const LANE_PLANNER_DIR_URL = pathToFileURL(path.join(ROOT, 'dashboard/lane-planner')).href + '/';
const MANIFEST_PATH = path.join(ROOT, 'scripts/check-lane-planner-split.manifest.json');

/** Basenames of every split module (app.js and the modules split out of it). */
export const SPLIT_MODULES = Object.freeze(Object.keys(JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')).modules).sort());

/** Every resolution the hook has seen that involves a lane-planner module:
 * { parent, url, tokenized } with parent and url as file URLs (query kept). */
export const resolutions = [];

/** Returns the split module basename for a lane-planner file URL, else null. */
function splitModuleName(url) {
  if (!url || !url.startsWith(LANE_PLANNER_DIR_URL)) return null;
  const rest = url.slice(LANE_PLANNER_DIR_URL.length).split(/[?#]/)[0];
  return SPLIT_MODULES.includes(rest) ? rest : null;
}

let registered = false;
let listener = null;

/** Calls fn({ parent, url, tokenized }) on every recorded resolution, in
 * order (null to stop). The load-effects test uses it to place dynamic
 * imports on the same timeline as the other load-time effects. */
export function setResolutionListener(fn) {
  listener = fn;
}

/** Registers the hook once per process. Safe to call more than once. */
export function registerFreshGraphHook() {
  if (registered) return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      const parent = context.parentURL || '';
      if (!result.url.startsWith(LANE_PLANNER_DIR_URL) && !parent.startsWith(LANE_PLANNER_DIR_URL)) return result;
      let url = result.url;
      let tokenized = false;
      if (splitModuleName(parent) && splitModuleName(url) && !new URL(url).search) {
        const token = new URL(parent).searchParams.get('t');
        if (token !== null) {
          const next = new URL(url);
          next.searchParams.set('t', token);
          url = next.href;
          tokenized = true;
        }
      }
      const entry = { parent, url, tokenized };
      resolutions.push(entry);
      if (listener) listener(entry);
      return tokenized ? { ...result, url } : result;
    },
  });
}
