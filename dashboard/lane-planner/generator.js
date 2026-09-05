// dashboard/lane-planner/generator.js
//
// Pure Markdown generation for the Lane Planner: turning a Layout JSON
// object into a fresh plan file, patching an existing plan file's lane
// setup blocks in place, seeding record tree front matter, and
// rendering the Parallel kickoff prompt. No server, no DOM, no
// network. Runs under plain `node` and, since the page in Lane 2 runs
// this module directly in the browser to build its preview pane, under
// a browser ES module import equally.
//
// This module never writes the middle dot with an em dash or an en
// dash substitute and never emits either character anywhere in its
// generated text; every separator below is a plain hyphen, a comma, or
// the literal middle dot character (U+00B7), which is the one
// non-ASCII punctuation mark the project's own convention allows.

import { ROLES, findModel, DEFAULTS } from './catalog.js';

const DOT = '·';

// ---------------------------------------------------------------------
// Small shared helpers. These back both renderNewPlan and
// renderLanesPatch so a freshly written lane and a freshly patched
// lane always produce byte identical setup blocks.
// ---------------------------------------------------------------------

/**
 * Converts a Layout JSON lane id ("L0", "L12") into the bare number a
 * `### Lane <N>: Title` header carries ("0", "12"). Lane ids are
 * always the letter L followed by a non-negative integer; anything
 * else is a caller error, since Lane 1's own settled interface
 * defines ids that way ("How lane ids are assigned").
 */
function laneNumber(id) {
  const match = /^L(\d+)$/.exec(String(id));
  if (!match) {
    throw new Error(`lane id "${id}" is not in the "L" plus non-negative integer form`);
  }
  return match[1];
}

function labelFor(modelId) {
  const model = findModel(modelId);
  return model ? model.label : String(modelId);
}

function runtimeLabelFor(model) {
  if (!model) return 'Claude';
  if (model.runtime === 'codex-dispatch') return 'Codex';
  if (model.runtime === 'agy') return 'Antigravity';
  return 'Claude';
}

function dependsOnLineFor(lane) {
  return Array.isArray(lane.dependsOn) && lane.dependsOn.length ? lane.dependsOn.join(', ') : 'none';
}

/**
 * The Worktree line. A read only lane (a critic, by convention) never
 * gets its own worktree. The integration lane runs on the real
 * repository as the single writer, per the plan's own Order and runner
 * facts convention, rather than in a lane worktree. Every other lane
 * gets the standard `/Users/anthony/.claude/worktrees/<planId>/<laneId>`
 * path the coordinator creates before launch.
 */
function worktreePathFor(layout, lane) {
  if (lane.readOnly) return 'none (read-only)';
  if (lane.role === ROLES.INTEGRATION) return 'shared, single writer';
  const planId = layout && layout.planId ? layout.planId : 'plan';
  return `/Users/anthony/.claude/worktrees/${planId}/${lane.id}`;
}

/**
 * Review: field. "controller + independent" when the lane carries a
 * completion reviewer (this is how the integration lane always
 * qualifies), "controller" when it carries an ordinary reviewer
 * (every writer lane, by Decisions locked item 5), and "none" for a
 * lane with neither (a read only critic or researcher).
 */
function reviewTierFor(lane) {
  if (lane.completionReviewer && lane.completionReviewer.modelId) return 'controller + independent';
  if (lane.reviewer && lane.reviewer.modelId) return 'controller';
  return 'none';
}

function controllerLineFor(lane, layout) {
  if (lane.role === ROLES.CRITIC) return 'none (this lane is the reviewer)';
  const tier = reviewTierFor(lane);
  if (tier === 'none') return 'none';
  const coordinatorModelId = layout && layout.coordinator ? layout.coordinator.modelId : null;
  const coordinatorLabel = coordinatorModelId ? labelFor(coordinatorModelId) : 'the coordinator';
  return `Claude/${coordinatorLabel} reads the diff on landing`;
}

function independentLineFor(lane) {
  if (lane.completionReviewer && lane.completionReviewer.modelId) {
    return `Claude/${labelFor(lane.completionReviewer.modelId)} ${DOT} ${lane.completionReviewer.effort || 'high'}`;
  }
  return 'none';
}

/**
 * Hygiene: line. A read only critic lane needs no sweep. Every other
 * lane gets its own `lane.hygiene` value if it carries one, mapped to
 * the readable default sentence when it matches DEFAULTS.hygiene, or
 * printed as given for a custom override; otherwise it falls back to
 * the same default sentence.
 */
function hygieneLineFor(lane) {
  if (lane.role === ROLES.CRITIC && lane.readOnly) return 'none (read-only critic lane)';
  const hygiene = lane.hygiene || DEFAULTS.hygiene;
  if (hygiene === DEFAULTS.hygiene) {
    return `Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 ${DOT} low)`;
  }
  return String(hygiene);
}

/**
 * Builds the exact nine line setup block for one lane: the Setup line,
 * its three indented runtime lines, then Worktree, Depends on, Agents,
 * Reviewers, and Hygiene, in that order, matching "Setup line format
 * the generator emits" in Lane 1's settled interfaces. This is the one
 * function renderNewPlan and renderLanesPatch both call, so a freshly
 * written lane and a freshly patched lane are always identical.
 *
 * The Layout JSON carries no per model fallback data (no alternate
 * model, no live availability note), so this generator does not
 * fabricate one: the three runtime lines name the lane's own model on
 * its own runtime and say "(not used for this lane)" on the other two,
 * rather than inventing a specific fallback model or a narrative
 * reason it might be unavailable. See this lane's completion report
 * for the reasoning.
 */
function setupBlockLines(lane, layout) {
  const model = findModel(lane.modelId);
  const label = model ? model.label : String(lane.modelId);
  const effort = lane.effort || 'high';
  const runtimeLabel = runtimeLabelFor(model);
  const reviewTier = reviewTierFor(lane);

  const lines = [];
  lines.push(`Setup: ${label} ${DOT} ${effort} ${DOT} Lane: ${runtimeLabel} ${DOT} Review: ${reviewTier}`);
  for (const runtime of ['Claude', 'Codex', 'Antigravity']) {
    if (runtime === runtimeLabel) {
      lines.push(`  ${runtime}: ${label} ${DOT} ${effort}`);
    } else {
      lines.push(`  ${runtime}: (not used for this lane)`);
    }
  }
  lines.push(`Worktree: ${worktreePathFor(layout, lane)}`);
  lines.push(`Depends on: ${dependsOnLineFor(lane)}`);
  lines.push('Agents: none');
  lines.push(`Reviewers: controller=${controllerLineFor(lane, layout)}; independent=${independentLineFor(lane)}`);
  lines.push(`Hygiene: ${hygieneLineFor(lane)}`);
  return lines;
}

function allowlistBlockLines(lane) {
  if (!Array.isArray(lane.ownedPaths) || lane.ownedPaths.length === 0) return [];
  const lines = ['```allowlist', `# Lane ${laneNumber(lane.id)} owns these paths.`];
  for (const path of lane.ownedPaths) lines.push(path);
  lines.push('```');
  return lines;
}

function newLaneBlockLines(lane, layout) {
  const lines = [];
  lines.push(`### Lane ${laneNumber(lane.id)}: ${lane.title || ''}`);
  lines.push('');
  for (const line of setupBlockLines(lane, layout)) lines.push(line);
  const allowlist = allowlistBlockLines(lane);
  if (allowlist.length) {
    lines.push('');
    for (const line of allowlist) lines.push(line);
  }
  lines.push('');
  lines.push('Work order:');
  lines.push('');
  lines.push('(empty work-order stub, fill in before this lane runs)');
  return lines;
}

/**
 * Orders a layout's lanes with every integration lane last, and
 * returns a shallow clone of the layout whose integration lane(s)
 * `dependsOn` is set to every other lane's id. The coordinator's
 * clarification on 2026-09-05 makes this unconditional: an integration
 * lane always depends on the full remaining set, regardless of what
 * `dependsOn` the caller supplied.
 */
function normalizeIntegrationDependsOn(layout) {
  const lanes = Array.isArray(layout.lanes) ? layout.lanes : [];
  const allIds = lanes.map((lane) => lane.id);
  const nextLanes = lanes.map((lane) => {
    if (lane.role !== ROLES.INTEGRATION) return lane;
    return { ...lane, dependsOn: allIds.filter((id) => id !== lane.id) };
  });
  return { ...layout, lanes: nextLanes };
}

function orderedLanes(layout) {
  const lanes = Array.isArray(layout.lanes) ? layout.lanes : [];
  const rest = lanes.filter((lane) => lane.role !== ROLES.INTEGRATION);
  const integration = lanes.filter((lane) => lane.role === ROLES.INTEGRATION);
  return [...rest, ...integration];
}

/**
 * Derives the plan file path and the record tree path from a layout's
 * own `targetDocsDir` and `planId`. The Layout JSON schema carries no
 * explicit plan file name, so this generator adopts one deterministic
 * convention (`PLAN-<planId>.md` inside the target docs folder) and
 * uses it consistently between renderNewPlan's own Kickoff section and
 * whatever path a caller later passes back into renderKickoff. See
 * this lane's completion report for the reasoning.
 */
function derivePaths(layout) {
  const targetDocsDir = layout.targetDocsDir;
  const planId = layout.planId;
  return {
    planPath: `${targetDocsDir}/PLAN-${planId}.md`,
    runTreePath: `${targetDocsDir}/runs/${planId}`,
  };
}

function nowUtc() {
  const iso = new Date().toISOString();
  return `${iso.slice(0, 16)}Z`;
}

// ---------------------------------------------------------------------
// Exported generator functions.
// ---------------------------------------------------------------------

/**
 * Renders a complete new plan file's Markdown text from a Layout JSON
 * object: an H1 from `layout.title`, a Context stub, the `## Lanes`
 * section with the Runner line and one `### Lane N: Title` block per
 * lane (integration always last, always depending on every other
 * lane, each writer lane's allowlist block included, every lane
 * carrying the same empty work-order stub `newLaneBlockLines` gives an
 * appended lane, so a brand new plan and a later patched plan are
 * byte identical in shape), a `## Decisions
 * log` section carrying any kept override warnings as dated lines, a
 * `## Build log` section with a baseline placeholder, and a `##
 * Kickoff` section with the Parallel kickoff prompt.
 */
export function renderNewPlan(layout) {
  const normalized = normalizeIntegrationDependsOn(layout);
  const lanes = orderedLanes(normalized);
  const { planPath, runTreePath } = derivePaths(normalized);

  const parts = [];
  parts.push(`# ${normalized.title}`);
  parts.push('');
  parts.push('## Context');
  parts.push('');
  parts.push('(fill in why this plan exists, what already exists and is reused, and any constraints)');
  parts.push('');
  parts.push('## Lanes');
  parts.push('');
  parts.push(`Runner: ${normalized.runner}`);
  parts.push('');

  lanes.forEach((lane, index) => {
    for (const line of newLaneBlockLines(lane, normalized)) parts.push(line);
    if (index < lanes.length - 1) parts.push('');
  });

  parts.push('');
  parts.push('## Decisions log');
  parts.push('');
  if (Array.isArray(normalized.overrides) && normalized.overrides.length) {
    for (const override of normalized.overrides) {
      parts.push(`- ${override.keptAt}: kept ${override.code} on ${override.slotId}: ${override.message}`);
    }
  } else {
    parts.push('- (no overrides kept yet)');
  }
  parts.push('');
  parts.push('## Build log');
  parts.push('');
  parts.push('- Baseline: pending');
  parts.push('');
  parts.push('## Kickoff');
  parts.push('');
  parts.push(renderKickoff(normalized, planPath, runTreePath));
  parts.push('');

  return parts.join('\n');
}

/**
 * Patches an existing plan file's text in place, per Decisions locked
 * item 3: matches lanes by lane number, rewrites only each matched
 * lane's setup line block, preserves every other line byte for byte,
 * appends any layout lane absent from the file at the end of the
 * Lanes section with an empty work-order stub, and flags (without
 * deleting) any file lane absent from the layout. Also rewrites the
 * plan-level `Runner:` line if one exists in the Lanes section, else
 * inserts one directly under the `## Lanes` heading. Applies
 * `normalizeIntegrationDependsOn` first, matching renderNewPlan, so a
 * patched integration lane's `Depends on:` line is always every other
 * lane's id regardless of what the caller's layout supplied.
 *
 * All of this only ever looks inside the Lanes region: the lines from
 * the `## Lanes` heading (an exact `^## Lanes\s*$` line) to the next
 * `^## ` heading or the end of the file. A fenced code block (a line
 * starting with three backticks toggles fence state) is tracked across
 * the whole file, and every line inside one is ignored for header
 * detection and for the setup-block boundary search, so an example
 * `### Lane N: Title` header quoted in a fenced sample, or a lane block
 * documented in a section that comes after the Lanes section (an
 * appendix, say), is never mistaken for a real lane, never rewritten,
 * and never reported as updated or flagged missing. New lanes are
 * always appended at the end of the Lanes region, directly before
 * whatever section follows it, never after a later section. If the
 * file has no `## Lanes` heading at all, one is inserted, with the
 * Runner line, before the first `## ` heading after the H1 (or at the
 * end of the file if there is none), and every layout lane is appended
 * there.
 *
 * The setup line block for an existing lane is the run starting at
 * the first line matching `^Setup:` after that lane's `### Lane N:`
 * header (and before the next lane header or the end of the Lanes
 * region), through the last consecutive line matching
 * `^(Setup|Worktree|Depends on|Agents|Reviewers|Hygiene):` or
 * `^\s+(Claude|Codex|Antigravity):`. Any prose between the header and
 * that first `Setup:` line is preserved byte for byte, since it is not
 * part of the block being replaced.
 *
 * When a matched lane's layout title differs from the file's header
 * title, the header is never rewritten (only decision 3's setup block
 * is in scope); that lane's id is instead collected into
 * `report.titleDiffers` so the caller can surface the mismatch.
 *
 * Any override in `layout.overrides` that was kept gets one dated line
 * appended under the `## Decisions log` heading, in the same format
 * `renderNewPlan` uses (`- <keptAt>: kept <code> on <slotId>:
 * <message>`); a line already present byte for byte in the file is
 * never duplicated. If the file has no `## Decisions log` heading, one
 * is added directly after the Lanes region (after any lanes just
 * appended there).
 *
 * Returns `{ text, report }`, where `report` is
 * `{ updated, appended, flaggedMissing, titleDiffers }`, each an array
 * of lane ids (or, for `flaggedMissing`, the `L<N>` id reconstructed
 * from the file's own header number, since a file lane absent from the
 * layout has no layout id to report).
 */
export function renderLanesPatch(existingPlanText, layout) {
  const normalizedLayout = normalizeIntegrationDependsOn(layout);
  const hasTrailingNewline = existingPlanText.endsWith('\n');
  const rawLines = existingPlanText.split('\n');
  const lines = hasTrailingNewline ? rawLines.slice(0, -1) : rawLines.slice();

  // A line starting with three backticks toggles fence state; the
  // delimiter line itself, and every line between a pair of them, is
  // "fenced" and ignored for header detection, section boundaries, and
  // the setup-block scan below.
  const fenced = new Array(lines.length).fill(false);
  {
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^```/.test(lines[i])) {
        inFence = !inFence;
        fenced[i] = true;
        continue;
      }
      fenced[i] = inFence;
    }
  }

  const isTopHeading = (i) => !fenced[i] && /^## /.test(lines[i]);
  const nextTopHeadingAfter = (start) => {
    for (let i = start; i < lines.length; i++) {
      if (isTopHeading(i)) return i;
    }
    return lines.length;
  };

  const layoutLanes = Array.isArray(normalizedLayout.lanes) ? normalizedLayout.lanes : [];
  const layoutLaneByNumber = new Map();
  for (const lane of layoutLanes) {
    layoutLaneByNumber.set(laneNumber(lane.id), lane);
  }

  const headerRegex = /^### Lane (\S+): (.*)$/;
  const report = { updated: [], appended: [], flaggedMissing: [], titleDiffers: [] };
  const editRanges = [];

  const lanesHeadingIndex = lines.findIndex((line, i) => !fenced[i] && /^## Lanes\s*$/.test(line));
  let lanesRegionEnd;

  if (lanesHeadingIndex === -1) {
    // No "## Lanes" heading anywhere in the file: synthesize one, with
    // the Runner line, before the first "## " heading after the H1 (or
    // at the end of the file), and append every layout lane there.
    let insertAt = lines.length;
    for (let i = 1; i < lines.length; i++) {
      if (isTopHeading(i)) {
        insertAt = i;
        break;
      }
    }
    const sectionLines = ['## Lanes', '', `Runner: ${normalizedLayout.runner}`, ''];
    for (const lane of layoutLanes) {
      for (const line of newLaneBlockLines(lane, normalizedLayout)) sectionLines.push(line);
      sectionLines.push('');
      report.appended.push(lane.id);
    }
    editRanges.push({ start: insertAt, end: insertAt, replacementLines: sectionLines });
    lanesRegionEnd = insertAt;
  } else {
    const regionStart = lanesHeadingIndex + 1;
    lanesRegionEnd = nextTopHeadingAfter(regionStart);

    const headers = [];
    for (let i = regionStart; i < lanesRegionEnd; i++) {
      if (fenced[i]) continue;
      const match = headerRegex.exec(lines[i]);
      if (match) headers.push({ index: i, number: match[1], title: match[2] });
    }

    headers.forEach((header, h) => {
      const lane = layoutLaneByNumber.get(header.number);
      if (!lane) {
        report.flaggedMissing.push(`L${header.number}`);
        return;
      }
      if (lane.title !== header.title) {
        report.titleDiffers.push(lane.id);
      }

      const boundary = h + 1 < headers.length ? headers[h + 1].index : lanesRegionEnd;

      let setupStart = -1;
      for (let i = header.index + 1; i < boundary; i++) {
        if (fenced[i]) continue;
        if (/^Setup:/.test(lines[i])) {
          setupStart = i;
          break;
        }
      }
      if (setupStart === -1) {
        // No Setup: line found for this lane before the next header or
        // the end of the Lanes region: nothing to rewrite, so this
        // lane's block is left completely untouched (and it is not
        // counted as updated, since nothing changed).
        return;
      }

      let setupEnd = setupStart;
      while (
        setupEnd < boundary &&
        !fenced[setupEnd] &&
        (/^(Setup|Worktree|Depends on|Agents|Reviewers|Hygiene):/.test(lines[setupEnd]) ||
          /^\s+(Claude|Codex|Antigravity):/.test(lines[setupEnd]))
      ) {
        setupEnd++;
      }

      editRanges.push({ start: setupStart, end: setupEnd, replacementLines: setupBlockLines(lane, normalizedLayout) });
      report.updated.push(lane.id);
    });

    let runnerIndex = -1;
    for (let i = regionStart; i < lanesRegionEnd; i++) {
      if (!fenced[i] && /^Runner:/.test(lines[i])) {
        runnerIndex = i;
        break;
      }
    }
    if (runnerIndex !== -1) {
      editRanges.push({
        start: runnerIndex,
        end: runnerIndex + 1,
        replacementLines: [`Runner: ${normalizedLayout.runner}`],
      });
    } else {
      editRanges.push({ start: regionStart, end: regionStart, replacementLines: ['', `Runner: ${normalizedLayout.runner}`] });
    }

    const newLanes = layoutLanes.filter((lane) => !headers.some((header) => header.number === laneNumber(lane.id)));
    if (newLanes.length > 0) {
      const appendedBlockLines = [];
      for (const lane of newLanes) {
        appendedBlockLines.push('');
        for (const line of newLaneBlockLines(lane, normalizedLayout)) appendedBlockLines.push(line);
        report.appended.push(lane.id);
      }
      appendedBlockLines.push('');
      editRanges.push({ start: lanesRegionEnd, end: lanesRegionEnd, replacementLines: appendedBlockLines });
    }
  }

  // Kept override warnings, one dated line each, under the Decisions
  // log heading; never duplicated, and the section is created after
  // the Lanes region if it does not already exist.
  const overrides = Array.isArray(normalizedLayout.overrides) ? normalizedLayout.overrides : [];
  if (overrides.length > 0) {
    const existingLines = new Set(lines);
    const overrideLines = [];
    for (const override of overrides) {
      const lineText = `- ${override.keptAt}: kept ${override.code} on ${override.slotId}: ${override.message}`;
      if (!existingLines.has(lineText)) {
        existingLines.add(lineText);
        overrideLines.push(lineText);
      }
    }
    if (overrideLines.length > 0) {
      const decisionsHeadingIndex = lines.findIndex((line, i) => !fenced[i] && /^## Decisions log\s*$/.test(line));
      if (decisionsHeadingIndex !== -1) {
        const decisionsSectionEnd = nextTopHeadingAfter(decisionsHeadingIndex + 1);
        let insertAt = decisionsSectionEnd;
        while (insertAt - 1 > decisionsHeadingIndex && lines[insertAt - 1].trim() === '') insertAt--;
        editRanges.push({ start: insertAt, end: insertAt, replacementLines: overrideLines });
      } else {
        editRanges.push({
          start: lanesRegionEnd,
          end: lanesRegionEnd,
          replacementLines: ['', '## Decisions log', '', ...overrideLines, ''],
        });
      }
    }
  }

  editRanges.sort((a, b) => a.start - b.start);

  const outputLines = [];
  let cursor = 0;
  for (const edit of editRanges) {
    outputLines.push(...lines.slice(cursor, edit.start));
    outputLines.push(...edit.replacementLines);
    cursor = edit.end;
  }
  outputLines.push(...lines.slice(cursor));

  const text = outputLines.join('\n') + (hasTrailingNewline ? '\n' : '');
  return { text, report };
}

/**
 * Renders the front matter text block for each `lanes/L<N>.md` file
 * the record tree holds, in the exact field set the reference run's
 * own lane files carry (see
 * /Users/anthony/Projects/docs/runs/2026-09-04-speed-first-parallel/lanes/L1.md):
 * lane, title, state, model, runner, worktree, review, depends_on,
 * updated, populated with this layout's real values rather than
 * new-run-tree.sh's generic "pending" placeholders.
 *
 * `model` is the bare model id (for example `sonnet-5`), matching that
 * reference file, not the display label or an effort suffix. `runner`
 * is the plan level runner choice (`layout.runner`, "coordinator" or
 * "fresh-chats"), also matching the reference file, not the lane's own
 * runtime; the runtime a given lane executes on already lives on its
 * setup line, so it is not repeated here under a different name.
 *
 * Returns an array of `{ fileName, frontMatter }`, one per lane in
 * `layout.lanes`, in that array's order. `planId` is accepted to match
 * the settled interface's signature; every value this function needs
 * beyond it already lives on `layout` itself.
 */
export function renderLaneSeeds(layout, planId) {
  void planId;
  const lanes = Array.isArray(layout.lanes) ? layout.lanes : [];
  const updated = nowUtc();

  return lanes.map((lane) => {
    const number = laneNumber(lane.id);
    const frontMatter = [
      '---',
      `lane: L${number}`,
      `title: ${lane.title || ''}`,
      'state: planned',
      `model: ${lane.modelId}`,
      `runner: ${layout.runner}`,
      `worktree: ${worktreePathFor(layout, lane)}`,
      'review: pending',
      `depends_on: ${dependsOnLineFor(lane)}`,
      `updated: ${updated}`,
      '---',
      '',
    ].join('\n');
    return { fileName: `L${number}.md`, frontMatter };
  });
}

/**
 * Renders the Parallel kickoff prompt text: `Run the <Project Name>
 * plan in parallel at <plan path>`, a blank line, `Read first: <plan
 * path> (including its Build log) and <run tree>/INDEX.md`, then, only
 * when `layout.lanes` includes a lane whose role is the critic role,
 * `Critique: Lane <N>, <plan path>` directly on the next line, with no
 * blank line before it, where `<N>` is that lane's own bare number (so
 * a critic lane with id L0 prints "Lane 0" and a critic lane with id
 * L2 prints "Lane 2"). When the layout carries no critic lane, the
 * Critique line is left out entirely rather than naming a lane that
 * does not exist. `<Project Name>` is `layout.title`, matching the
 * steps skill's own kickoff convention, where the plan's own H1 names
 * the project.
 */
export function renderKickoff(layout, planPath, runTreePath) {
  const lines = [];
  lines.push(`Run the ${layout.title} plan in parallel at ${planPath}`);
  lines.push('');
  lines.push(`Read first: ${planPath} (including its Build log) and ${runTreePath}/INDEX.md`);
  const lanes = Array.isArray(layout.lanes) ? layout.lanes : [];
  const critic = lanes.find((lane) => lane.role === ROLES.CRITIC);
  if (critic) {
    lines.push(`Critique: Lane ${laneNumber(critic.id)}, ${planPath}`);
  }
  return lines.join('\n');
}
