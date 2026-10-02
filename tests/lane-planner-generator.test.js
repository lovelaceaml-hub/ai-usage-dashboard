import test from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  renderNewPlan,
  renderLanesPatch,
  patchPlanLanes,
  renderLaneSeeds,
  renderKickoff,
  renderWorkOrder,
  WORK_ORDER_PREAMBLE,
  ORDER_MARKER,
  parsePlanLanes,
  parsePlanTeams,
  migrateLayout,
  renderTeamsSection,
  layoutFromParsedPlan,
} from '../dashboard/lane-planner/generator.js';
import { PRESETS, ROLES, DEFAULTS } from '../dashboard/lane-planner/catalog.js';
import { checkLayout } from '../dashboard/lane-planner/rules.js';

const FIXTURES_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'lane-planner');
const NEW_RUN_TREE_SCRIPT = '/Users/anthony/.claude/scripts/new-run-tree.sh';
const REAL_PLAN_FIXTURE = join(FIXTURES_DIR, 'real-lane-planner-plan.md');

// Built from code points rather than typed as literal glyphs, so this
// test file's own source never contains an em dash or an en dash
// character.
const EM_DASH = String.fromCharCode(0x2014);
const EN_DASH = String.fromCharCode(0x2013);

function assertNoEmOrEnDash(text, label) {
  assert.ok(!text.includes(EM_DASH), `${label} contains an em dash`);
  assert.ok(!text.includes(EN_DASH), `${label} contains an en dash`);
}

function sampleLayout() {
  return {
    schemaVersion: 1,
    title: 'Lane Planner',
    planId: '2026-09-05-lane-planner-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'critic',
        title: 'Attack this plan',
        modelId: 'opus-5',
        effort: 'high',
        readOnly: true,
        dependsOn: [],
      },
      {
        id: 'L1',
        role: 'writer',
        title: 'Plan generator and catalog',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        ownedPaths: ['/Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1/dashboard/lane-planner/catalog.js'],
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: [],
      },
      {
        id: 'L2',
        role: 'researcher',
        title: 'Live pool research',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        readOnly: true,
        dependsOn: [],
      },
      {
        // Intentionally supplies a wrong, partial dependsOn: renderNewPlan
        // must overwrite this with every other lane's id regardless.
        id: 'L9',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        hygiene: 'gemini-3.8-flash-low',
        dependsOn: ['L0'],
      },
    ],
    overrides: [
      {
        slotId: 'L1',
        code: 'pool-full',
        message: "Gemini 3.8 Flash's pool is at 100 percent",
        keptAt: '2026-09-05T15:00Z',
      },
    ],
  };
}

test('renderNewPlan emits an H1 from the title and the Context, Lanes, Decisions log, Build log, and Kickoff sections', () => {
  const text = renderNewPlan(sampleLayout());
  assert.match(text, /^# Lane Planner\n/);
  assert.match(text, /## Context/);
  assert.match(text, /## Lanes\n\nRunner: coordinator\n/);
  assert.match(text, /## Decisions log/);
  assert.match(text, /- 2026-09-05T15:00Z: kept pool-full on L1: Gemini 3.8 Flash's pool is at 100 percent/);
  assert.match(text, /## Build log\n\n- Baseline: pending/);
  assert.match(text, /## Kickoff\n\nRun the Lane Planner plan in parallel at/);
});

test('renderNewPlan puts the integration lane last and makes it depend on every other lane, overwriting a wrong dependsOn', () => {
  const text = renderNewPlan(sampleLayout());
  const headerOrder = [...text.matchAll(/^### Lane (\d+):/gm)].map((match) => match[1]);
  assert.deepStrictEqual(headerOrder, ['0', '1', '2', '9']);

  const integrationBlock = text.slice(text.indexOf('### Lane 9:'));
  assert.match(integrationBlock, /Depends on: L0, L1, L2/);
});

test('renderNewPlan writes the allowlist block for a writer lane with owned paths', () => {
  const text = renderNewPlan(sampleLayout());
  assert.match(
    text,
    /```allowlist\n# Lane 1 owns these paths\.\n\/Users\/anthony\/\.claude\/worktrees\/2026-09-05-lane-planner-test\/L1\/dashboard\/lane-planner\/catalog\.js\n```/
  );
});

test('renderNewPlan gives every lane block the same empty work-order stub an appended lane gets', () => {
  const text = renderNewPlan(sampleLayout());
  const headerIndexes = [...text.matchAll(/^### Lane (\d+):/gm)].map((match) => match.index);
  assert.strictEqual(headerIndexes.length, 4);

  headerIndexes.forEach((start, i) => {
    const end = i + 1 < headerIndexes.length ? headerIndexes[i + 1] : text.length;
    const block = text.slice(start, end);
    assert.match(block, /\nWork order:\n\n\(empty work-order stub, fill in before this lane runs\)\n/, `lane block at index ${i} is missing the work order stub`);
  });
});

test('renderNewPlan never writes a header of the form "Lane L<n>"', () => {
  const text = renderNewPlan(sampleLayout());
  assert.ok(!/Lane L\d/.test(text), 'a generated header names "Lane L<n>" instead of "Lane <n>"');
  assert.match(text, /### Lane 0: /);
  assert.match(text, /### Lane 9: /);
});

test('renderNewPlan output never contains an em dash or an en dash', () => {
  assertNoEmOrEnDash(renderNewPlan(sampleLayout()), 'renderNewPlan output');
});

test('round 6 finding H1 (second symptom): a lane whose independent reviewer is gpt-5.6-terra (Codex) renders its Reviewers line with a "Codex/" prefix, never a hardcoded "Claude/"', () => {
  const layout = sampleLayout();
  const writerLane = layout.lanes.find((l) => l.id === 'L1');
  writerLane.reviewer = { modelId: 'gpt-5.6-terra', effort: 'high' };

  const text = renderNewPlan(layout);
  const lane1Block = text.slice(text.indexOf('### Lane 1:'), text.indexOf('### Lane 2:'));
  const reviewersLine = lane1Block.split('\n').find((l) => l.startsWith('Reviewers:'));

  assert.ok(reviewersLine, 'expected Lane 1 to carry a Reviewers line');
  assert.match(
    reviewersLine,
    /independent=Codex\/GPT-5\.6 Terra · high/,
    `expected the independent segment to name the real Codex runtime prefix: ${JSON.stringify(reviewersLine)}`,
  );
  assert.doesNotMatch(
    reviewersLine,
    /independent=Claude\/GPT-5\.6 Terra/,
    `expected no hardcoded "Claude/" prefix in front of a Codex model: ${JSON.stringify(reviewersLine)}`,
  );
});

test('renderNewPlan output parses with new-run-tree.sh and seeds one lane file per lane header', (t) => {
  if (!existsSync(NEW_RUN_TREE_SCRIPT)) {
    t.skip(`new-run-tree.sh not found at ${NEW_RUN_TREE_SCRIPT} in this sandbox`);
    return;
  }

  const layout = sampleLayout();
  const planText = renderNewPlan(layout);

  const tmpDocsDir = mkdtempSync(join(tmpdir(), 'lane-planner-runtree-'));
  const planPath = join(tmpDocsDir, `PLAN-${layout.planId}.md`);
  writeFileSync(planPath, planText, 'utf8');

  try {
    const result = spawnSync('bash', [NEW_RUN_TREE_SCRIPT, tmpDocsDir, layout.planId, planPath], {
      encoding: 'utf8',
    });
    if (result.error) {
      t.skip(`could not run new-run-tree.sh in this sandbox: ${result.error.message}`);
      return;
    }
    assert.strictEqual(result.status, 0, `new-run-tree.sh exited ${result.status}: ${result.stderr}`);

    const runDir = join(tmpDocsDir, 'runs', layout.planId);
    assert.ok(existsSync(join(runDir, 'INDEX.md')), 'INDEX.md was not created');
    assert.ok(existsSync(join(runDir, 'lanes', 'L0.md')), 'lanes/L0.md was not created');
    assert.ok(existsSync(join(runDir, 'lanes', 'L1.md')), 'lanes/L1.md was not created');
    assert.ok(existsSync(join(runDir, 'lanes', 'L2.md')), 'lanes/L2.md was not created');
    assert.ok(existsSync(join(runDir, 'lanes', 'L9.md')), 'lanes/L9.md was not created');
  } finally {
    rmSync(tmpDocsDir, { recursive: true, force: true });
  }
});

test('renderLanesPatch matches the recorded fixture output exactly', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  // The recorded fixture predates the 2026-10-01 Opus-only ruling, when the
  // default Hygiene sentence named Haiku 4.5 as the sweep's fallback. The
  // generator now writes the routing table's fallback instead (the Opus
  // 5.5 controller does the sweep itself); every other byte must still
  // match the recording. (Results plan 2026-10, Lane 3: the fixture file is
  // outside that lane's ownership, so the sentence is swapped here.)
  const expectedText = readFileSync(join(FIXTURES_DIR, 'expected-patched-plan.md'), 'utf8')
    .split('Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)')
    .join('Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)');

  const { text, report } = renderLanesPatch(existingText, layout);

  assert.strictEqual(text, expectedText);
  assert.deepStrictEqual(report.updated.sort(), ['L0', 'L1']);
  assert.deepStrictEqual(report.appended, ['L3']);
  assert.deepStrictEqual(report.flaggedMissing, ['L2']);
  assert.deepStrictEqual(report.titleDiffers, ['L0']);
});

test('renderLanesPatch preserves every non setup line byte for byte, including prose between a header and its Setup line', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const { text } = renderLanesPatch(existingText, layout);

  // Prose between the Lane 1 header and its Setup: line.
  assert.ok(
    text.includes(
      'The pure module layer: no server, no DOM, no network. This is the lane the other two build against. This whole paragraph sits between the header and the Setup line and must survive untouched.'
    )
  );
  // Work order and acceptance criteria prose, untouched.
  assert.ok(text.includes('1. Do the critique.'));
  assert.ok(text.includes('2. Write findings to research/attack.md.'));
  assert.ok(
    text.includes(
      'Acceptance criteria that must survive untouched: the module exports MODELS, ROLES, DEFAULTS, PRESETS, exactly as named in Settled interfaces.'
    )
  );
  // The allowlist block, untouched.
  assert.ok(text.includes('/Users/anthony/.claude/worktrees/sample-plan/L1/dashboard/lane-planner/catalog.js'));
  // Context and Decisions locked prose above the Lanes section, untouched.
  assert.ok(text.includes('Some context stub text that must survive untouched, word for word, no matter what the layout says.'));
});

test('renderLanesPatch rewrites a matched lane\'s setup block but never its header title, even when the layout title differs', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const { text, report } = renderLanesPatch(existingText, layout);

  // The layout's L0 title is "Attack this revised plan", but the file's
  // header must stay exactly as it was.
  assert.ok(text.includes('### Lane 0: Attack this plan'));
  assert.ok(!text.includes('### Lane 0: Attack this revised plan'));
  assert.ok(report.titleDiffers.includes('L0'));

  // The setup block itself is still rewritten to the layout's new
  // effort for L0.
  const lane0Block = text.slice(text.indexOf('### Lane 0:'), text.indexOf('### Lane 1:'));
  assert.match(lane0Block, /Setup: Opus 5 · xhigh/);
});

test('renderLanesPatch appends a lane absent from the file with an empty work order stub, and flags a file lane absent from the layout without deleting it', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const { text, report } = renderLanesPatch(existingText, layout);

  assert.ok(text.includes('### Lane 3: New research lane'));
  assert.ok(text.includes('(empty work-order stub, fill in before this lane runs)'));
  assert.deepStrictEqual(report.appended, ['L3']);

  // Lane 2 is not in the layout, so it must still be fully present.
  assert.ok(text.includes('### Lane 2: A retired research lane'));
  assert.ok(
    text.includes(
      "This lane was cut from the plan's current layout and must never be deleted from the file, only flagged, because deleting a lane's record silently would erase its history."
    )
  );
  assert.deepStrictEqual(report.flaggedMissing, ['L2']);
});

test('renderLanesPatch rewrites the canonical plan level Runner line and leaves an unrelated Runner line elsewhere untouched', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const { text } = renderLanesPatch(existingText, layout);

  assert.match(text, /## Lanes\n\nRunner: coordinator\n/);
  assert.ok(
    text.includes(
      'Runner: fresh-chats. This second Runner line is not the canonical one, is not directly under the Lanes heading, and must not be touched by the patch.'
    )
  );
});

test('renderLanesPatch output never contains an em dash or an en dash', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const { text } = renderLanesPatch(existingText, layout);
  assertNoEmOrEnDash(text, 'renderLanesPatch output');
});

test('renderLanesPatch ignores a fenced example header, a fenced real-looking Lane 7 block inside the Lanes section, and a Lane 9 block in an Appendix after the Lanes section', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'fenced-and-appendix-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'fenced-and-appendix-plan.md'), 'utf8');

  const { text, report } = renderLanesPatch(existingText, layout);

  const fencedPlaceholder = [
    '```markdown',
    '### Lane <N>: <Title>',
    'Setup: <model> · <effort> · Lane: <Codex | Claude | Antigravity> · Review: <controller | controller + independent | none>',
    '```',
  ].join('\n');
  const fencedLane7 = [
    '```markdown',
    '### Lane 7: Example',
    '',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    '  Claude: Opus 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: none (read-only)',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none (read-only critic lane)',
    '```',
  ].join('\n');
  const appendixLane9 = [
    '```markdown',
    '### Lane 9: Old',
    '',
    'Setup: Haiku 4.5 · low · Lane: Claude · Review: none',
    '  Claude: Haiku 4.5 · low',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: none (read-only)',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none (read-only critic lane)',
    '```',
  ].join('\n');

  // Every fenced or post-Lanes-section sample survives byte for byte.
  assert.ok(text.includes(fencedPlaceholder), 'the fenced "### Lane <N>: <Title>" placeholder was altered');
  assert.ok(text.includes(fencedLane7), 'the fenced real-looking "### Lane 7: Example" block was altered');
  assert.ok(text.includes(appendixLane9), 'the "### Lane 9: Old" block in the Appendix was altered');

  // None of the fenced or post-Lanes-section samples ever show up in
  // the report, under any bucket.
  const allReported = [...report.updated, ...report.appended, ...report.flaggedMissing, ...report.titleDiffers];
  assert.ok(!allReported.includes('L<N>'), 'report lists the literal fenced placeholder header');
  assert.ok(!allReported.includes('L7'), 'report lists the fenced Lane 7 example');
  assert.ok(!allReported.includes('L9'), 'report lists the Appendix Lane 9 block');

  // The real Lanes section lanes are still patched normally.
  assert.deepStrictEqual(report.updated.sort(), ['L0', 'L1']);
  assert.deepStrictEqual(report.appended, ['L3']);
  assert.deepStrictEqual(report.flaggedMissing, []);

  // Runner rewritten inside the real Lanes region.
  assert.match(text, /## Lanes\n\nRunner: coordinator\n/);

  // The appended Lane 3 lands before the Appendix heading, never after it.
  const laneThreeIndex = text.indexOf('### Lane 3: New research lane');
  const appendixIndex = text.indexOf('## Appendix');
  assert.ok(laneThreeIndex !== -1 && appendixIndex !== -1 && laneThreeIndex < appendixIndex, 'appended Lane 3 did not land before the Appendix');
});

test('renderLanesPatch output never contains an em dash or an en dash (fenced and appendix fixture)', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'fenced-and-appendix-layout.json'), 'utf8'));
  const existingText = readFileSync(join(FIXTURES_DIR, 'fenced-and-appendix-plan.md'), 'utf8');
  const { text } = renderLanesPatch(existingText, layout);
  assertNoEmOrEnDash(text, 'renderLanesPatch fenced/appendix output');
});

const REAL_LANE_PLANNER_PLAN = '/Users/anthony/Projects/docs/PLAN-lane-planner.md';

test('renderLanesPatch patches the real Lane Planner plan file with a report listing only L0 through L5', (t) => {
  if (!existsSync(REAL_LANE_PLANNER_PLAN)) {
    t.skip(`${REAL_LANE_PLANNER_PLAN} not found in this sandbox`);
    return;
  }

  const existingText = readFileSync(REAL_LANE_PLANNER_PLAN, 'utf8');
  const laneIds = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];
  const layout = {
    schemaVersion: 1,
    title: 'Lane Planner',
    planId: '2026-09-05-lane-planner',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: REAL_LANE_PLANNER_PLAN,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: laneIds.map((id, index) => ({
      id,
      role: index === laneIds.length - 1 ? 'integration' : index === 0 ? 'critic' : 'writer',
      title: `Verification stand-in for ${id}`,
      modelId: 'sonnet-5',
      effort: 'high',
      readOnly: index === 0,
      dependsOn: [],
    })),
    overrides: [],
  };

  const { report } = renderLanesPatch(existingText, layout);
  const allReported = [...report.updated, ...report.appended, ...report.flaggedMissing].sort();
  assert.deepStrictEqual(allReported, ['L0', 'L1', 'L2', 'L3', 'L4', 'L5']);
  assert.deepStrictEqual(report.flaggedMissing, []);
});

test('renderLanesPatch writes kept overrides into an existing Decisions log section, never duplicating a line already present', () => {
  const existingText = [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: fresh-chats',
    '',
    '### Lane 0: Writer lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
    'Work order:',
    '1. Do the work.',
    '',
    '## Decisions log',
    '',
    '- 2026-09-01T00:00Z: kept pool-full on L0: an already recorded override.',
    '',
    '## Build log',
    '',
    '- Baseline: pending',
    '',
  ].join('\n');

  const layout = {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: null,
    runner: 'fresh-chats',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L0', role: 'writer', title: 'Writer lane', modelId: 'sonnet-5', effort: 'high', dependsOn: [] },
    ],
    overrides: [
      {
        slotId: 'L0',
        code: 'pool-full',
        message: 'an already recorded override.',
        keptAt: '2026-09-01T00:00Z',
      },
      {
        slotId: 'L0',
        code: 'pool-unknown',
        message: 'a brand new override kept just now.',
        keptAt: '2026-09-05T15:00Z',
      },
    ],
  };

  const { text } = renderLanesPatch(existingText, layout);

  // The new override is written under the existing heading.
  assert.match(text, /## Decisions log\n\n- 2026-09-01T00:00Z: kept pool-full on L0: an already recorded override\.\n- 2026-09-05T15:00Z: kept pool-unknown on L0: a brand new override kept just now\.\n\n## Build log/);

  // The line that already existed byte for byte is never duplicated.
  const occurrences = text.split('2026-09-01T00:00Z: kept pool-full on L0').length - 1;
  assert.strictEqual(occurrences, 1);
});

test('renderLanesPatch adds a Decisions log section after the Lanes section when none exists', () => {
  const existingText = [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: fresh-chats',
    '',
    '### Lane 0: Writer lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
    'Work order:',
    '1. Do the work.',
    '',
    '## Build log',
    '',
    '- Baseline: pending',
    '',
  ].join('\n');

  const layout = {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: null,
    runner: 'fresh-chats',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L0', role: 'writer', title: 'Writer lane', modelId: 'sonnet-5', effort: 'high', dependsOn: [] },
    ],
    overrides: [
      { slotId: 'L0', code: 'pool-full', message: 'kept anyway.', keptAt: '2026-09-05T15:00Z' },
    ],
  };

  const { text } = renderLanesPatch(existingText, layout);
  assert.match(text, /Work order:\n1\. Do the work\.\n\n\n## Decisions log\n\n- 2026-09-05T15:00Z: kept pool-full on L0: kept anyway\.\n\n## Build log/);
});

test('renderLanesPatch normalizes an integration lane\'s Depends on line, overwriting a wrong dependsOn, matching renderNewPlan', () => {
  const existingText = [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
    'Work order:',
    '1. Do the work.',
    '',
    '### Lane 1: Integration',
    '',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    '  Claude: Fable 5.1 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: shared, single writer',
    'Depends on: L0',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
    'Work order:',
    '1. Merge.',
    '',
  ].join('\n');

  const layout = {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L0', role: 'writer', title: 'Writer lane', modelId: 'sonnet-5', effort: 'high', dependsOn: [] },
      {
        // Intentionally wrong, empty dependsOn: the patch must
        // overwrite this with every other lane's id, just like
        // renderNewPlan does.
        id: 'L1',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        dependsOn: [],
      },
    ],
    overrides: [],
  };

  const { text } = renderLanesPatch(existingText, layout);
  const integrationBlock = text.slice(text.indexOf('### Lane 1: Integration'));
  assert.match(integrationBlock, /Depends on: L0\n/);
});

test('renderLaneSeeds returns the exact front matter field set, in order, for every lane', () => {
  const layout = sampleLayout();
  const seeds = renderLaneSeeds(layout, layout.planId);

  assert.strictEqual(seeds.length, layout.lanes.length);
  assert.deepStrictEqual(
    seeds.map((seed) => seed.fileName),
    ['L0.md', 'L1.md', 'L2.md', 'L9.md']
  );

  const fieldNames = (frontMatter) =>
    frontMatter
      .split('\n')
      .filter((line) => /^[a-z_]+:/.test(line))
      .map((line) => line.split(':')[0]);

  for (const seed of seeds) {
    assert.deepStrictEqual(
      fieldNames(seed.frontMatter),
      ['lane', 'title', 'state', 'model', 'runner', 'worktree', 'review', 'depends_on', 'updated']
    );
    assert.ok(seed.frontMatter.startsWith('---\n'));
    assert.ok(seed.frontMatter.trimEnd().endsWith('---'));
  }

  const l1 = seeds.find((seed) => seed.fileName === 'L1.md');
  assert.ok(l1.frontMatter.includes('lane: L1'));
  assert.ok(l1.frontMatter.includes('title: Plan generator and catalog'));
  assert.ok(l1.frontMatter.includes('state: planned'));
  assert.ok(l1.frontMatter.includes('model: gemini-3.8-flash'));
  assert.ok(l1.frontMatter.includes('runner: coordinator'));
  assert.ok(l1.frontMatter.includes('review: pending'));
  assert.ok(l1.frontMatter.includes('depends_on: none'));

  // model is the bare model id, never the display label or an effort
  // suffix, matching the reference run's own lane files.
  assert.ok(!l1.frontMatter.includes('Gemini 3.8 Flash'));

  // runner is the plan level runner choice, the same for every lane in
  // this layout, never a per-lane runtime label.
  for (const seed of seeds) {
    assert.ok(seed.frontMatter.includes('runner: coordinator'));
    assert.ok(!/runner: (Claude|Codex|Antigravity)\b/.test(seed.frontMatter));
  }
});

test('renderLaneSeeds output never contains an em dash or an en dash', () => {
  const layout = sampleLayout();
  const seeds = renderLaneSeeds(layout, layout.planId);
  for (const seed of seeds) assertNoEmOrEnDash(seed.frontMatter, `renderLaneSeeds ${seed.fileName}`);
});

test('renderKickoff emits the exact Parallel kickoff prompt shape when the critic lane is L0', () => {
  const layout = {
    title: 'Lane Planner',
    lanes: [{ id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5' }],
  };
  const text = renderKickoff(layout, '/Users/anthony/Projects/docs/PLAN-lane-planner.md', '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner');

  assert.strictEqual(
    text,
    [
      'Run the Lane Planner plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner.md',
      '',
      'Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md',
      'Critique: Lane 0, /Users/anthony/Projects/docs/PLAN-lane-planner.md',
    ].join('\n')
  );
});

test('renderKickoff names the real critic lane number when the critic is not L0', () => {
  const layout = {
    title: 'Lane Planner',
    lanes: [
      { id: 'L0', role: 'writer', title: 'Writer lane', modelId: 'sonnet-5' },
      { id: 'L2', role: 'critic', title: 'Attack this plan', modelId: 'opus-5' },
    ],
  };
  const text = renderKickoff(layout, '/Users/anthony/Projects/docs/PLAN-lane-planner.md', '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner');

  assert.strictEqual(
    text,
    [
      'Run the Lane Planner plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner.md',
      '',
      'Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md',
      'Critique: Lane 2, /Users/anthony/Projects/docs/PLAN-lane-planner.md',
    ].join('\n')
  );
});

test('renderKickoff omits the Critique line entirely when the layout has no critic lane', () => {
  const layout = {
    title: 'Lane Planner',
    lanes: [{ id: 'L0', role: 'writer', title: 'Writer lane', modelId: 'sonnet-5' }],
  };
  const text = renderKickoff(layout, '/Users/anthony/Projects/docs/PLAN-lane-planner.md', '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner');

  assert.strictEqual(
    text,
    [
      'Run the Lane Planner plan in parallel at /Users/anthony/Projects/docs/PLAN-lane-planner.md',
      '',
      'Read first: /Users/anthony/Projects/docs/PLAN-lane-planner.md (including its Build log) and /Users/anthony/Projects/docs/runs/2026-09-05-lane-planner/INDEX.md',
    ].join('\n')
  );
});

test('renderKickoff omits the Critique line when layout.lanes is absent', () => {
  const text = renderKickoff({ title: 'Lane Planner' }, '/Users/anthony/Projects/docs/PLAN-lane-planner.md', '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner');
  assert.ok(!text.includes('Critique:'));
});

test('renderKickoff output never contains an em dash or an en dash', () => {
  const layout = {
    title: 'Lane Planner',
    lanes: [{ id: 'L0', role: 'critic', title: 'Attack this plan', modelId: 'opus-5' }],
  };
  const text = renderKickoff(layout, '/a/PLAN.md', '/a/runs/x');
  assertNoEmOrEnDash(text, 'renderKickoff output');
});

test('renderKickoff, renderNewPlan, renderLanesPatch, renderLaneSeeds, and renderWorkOrder all ignore a lane whose id or modelId is null or empty', () => {
  const unusableById = { id: null, role: 'writer', title: 'No id', modelId: 'sonnet-5', effort: 'high', dependsOn: [] };
  const unusableByModel = { id: 'L9', role: 'writer', title: 'No model', modelId: '', effort: 'high', dependsOn: [] };
  const usableWriter = {
    id: 'L1',
    role: 'writer',
    title: 'Real writer',
    modelId: 'sonnet-5',
    effort: 'high',
    dependsOn: [],
  };
  const layout = {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [unusableById, unusableByModel, usableWriter],
    overrides: [],
  };

  // renderNewPlan: only the real lane gets a header.
  const newPlanText = renderNewPlan(layout);
  assert.ok(newPlanText.includes('### Lane 1: Real writer'));
  assert.ok(!newPlanText.includes('No id'));
  assert.ok(!newPlanText.includes('No model'));

  // renderLaneSeeds: only one seed, for the real lane.
  const seeds = renderLaneSeeds(layout, layout.planId);
  assert.deepStrictEqual(
    seeds.map((seed) => seed.fileName),
    ['L1.md']
  );

  // renderKickoff: a critic among the unusable lanes is never named.
  const kickoffLayout = {
    title: 'A Plan',
    lanes: [
      { id: null, role: 'critic', title: 'Broken critic', modelId: 'opus-5' },
      usableWriter,
    ],
  };
  const kickoffText = renderKickoff(kickoffLayout, '/a/PLAN.md', '/a/runs/x');
  assert.ok(!kickoffText.includes('Critique:'));

  // renderLanesPatch: only the real lane is reported as appended.
  const existingText = ['# A Plan', '', '## Lanes', '', 'Runner: coordinator', ''].join('\n');
  const { report } = renderLanesPatch(existingText, layout);
  assert.deepStrictEqual(report.appended, ['L1']);

  // renderWorkOrder: an unusable lane renders nothing.
  assert.strictEqual(renderWorkOrder(layout, unusableById, '/a/PLAN.md', '/a/runs/x'), '');
  assert.strictEqual(renderWorkOrder(layout, unusableByModel, '/a/PLAN.md', '/a/runs/x'), '');
  assert.ok(renderWorkOrder(layout, usableWriter, '/a/PLAN.md', '/a/runs/x').includes('### Lane 1: Real writer'));
});

// ---------------------------------------------------------------------
// F3: fallback and agents fields (Settled interfaces, decisions locked
// item 5). Behavior tests only, never source-text regexes, against
// what setupBlockLines/renderLanesPatch actually render.
// ---------------------------------------------------------------------

function writerWithFallbackLayout() {
  return {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L1',
        role: 'writer',
        title: 'Writer with fallback',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        fallback: { modelId: 'sonnet-5', effort: 'high' },
        agents: 'one Sonnet 5 read-only Claude subagent',
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: [],
      },
    ],
    overrides: [],
  };
}

test('a layout lane carrying fallback and agents renders a fallback segment on the Setup line and its own runtime row, and renders the given Agents text', () => {
  const text = renderNewPlan(writerWithFallbackLayout());
  assert.match(text, /Setup: Gemini 3\.8 Flash · high \(fallback: Sonnet 5 · high\) · Lane: Antigravity · Review: controller\n/);
  assert.match(text, /\n {2}Antigravity: Gemini 3\.8 Flash · high \(fallback: Sonnet 5 · high\)\n/);
  assert.match(text, /\n {2}Claude: \(not used for this lane\)\n/);
  assert.match(text, /\n {2}Codex: \(not used for this lane\)\n/);
  assert.match(text, /\nAgents: one Sonnet 5 read-only Claude subagent\n/);
});

test('a layout lane carrying neither fallback nor agents renders the plain Setup line and "Agents: none", exactly as before F3', () => {
  const layout = writerWithFallbackLayout();
  delete layout.lanes[0].fallback;
  delete layout.lanes[0].agents;
  const text = renderNewPlan(layout);
  assert.match(text, /Setup: Gemini 3\.8 Flash · high · Lane: Antigravity · Review: controller\n/);
  assert.match(text, /\n {2}Antigravity: Gemini 3\.8 Flash · high\n/);
  assert.match(text, /\nAgents: none\n/);
});

test('renderNewPlan output with fallback and agents fields never contains an em dash or an en dash', () => {
  assertNoEmOrEnDash(renderNewPlan(writerWithFallbackLayout()), 'renderNewPlan fallback/agents output');
});

test('renderLanesPatch preserves a matched lane\'s existing Setup line, runtime rows, and Agents line byte for byte when the layout lane carries neither fallback nor agents', () => {
  const existingText = [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer lane',
    '',
    'Setup: Sonnet 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high (fallback: Opus 5 · xhigh)',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: one Sonnet 5 read-only Claude subagent',
    // independent names the layout lane's own reviewer (Sonnet 5 ·
    // high), matching finding D's fix in independentLineFor, so this
    // Reviewers line is already exactly what a fresh render would
    // produce and the "nothing needed to change" premise below holds.
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Sonnet 5 · high',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)',
    '',
    'Work order:',
    '1. Do the work.',
    '',
  ].join('\n');

  const layout = {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'writer',
        title: 'Writer lane',
        modelId: 'sonnet-5',
        effort: 'high',
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: [],
      },
    ],
    overrides: [],
  };

  const { text, report } = renderLanesPatch(existingText, layout);
  assert.deepStrictEqual(report.updated, ['L0']);
  // Nothing in this fixture actually needed to change: the layout's
  // own fields already match every regenerated line, and the fields
  // this test exists to check (Setup, the three runtime rows, and
  // Agents) are preserved untouched because the layout lane carries
  // neither fallback nor agents.
  assert.strictEqual(text, existingText);
});

test('renderLanesPatch preserves the real Lane Planner plan\'s Lane 0 and Lane 5 Setup lines, runtime rows, and Agents lines byte for byte when the layout carries neither fallback nor agents for those lanes', () => {
  const existingText = readFileSync(REAL_PLAN_FIXTURE, 'utf8');

  const lane0Lines = {
    setup: 'Setup: Opus 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: none',
    claude: '  Claude: Opus 5 · high (fallback: Opus 5 · xhigh)',
    codex: '  Codex: gpt-5.6-sol · high (fallback: none, codex primary is at 100 percent until Thu 2026-09-10 3:50 PM)',
    antigravity: '  Antigravity: gemini-3.1-pro-high · high (fallback: gemini-3.8-flash-high · high)',
    agents: 'Agents: one Opus 5 read-only Claude subagent',
  };
  const lane5Lines = {
    setup: 'Setup: Fable 5.1 · high (fallback: Opus 5 · high) · Lane: Claude · Review: controller + independent',
    claude: '  Claude: Fable 5.1 · high (fallback: Opus 5 · high)',
    codex: '  Codex: gpt-5.6-sol · high (read-only critique only, and only if codex primary is below 100 percent)',
    antigravity: '  Antigravity: gemini-3.1-pro-high · high (fallback: gemini-3.8-flash-high · high)',
    agents: 'Agents: none for the merge; one Opus 5 · high read-only reviewer subagent for the completion review',
  };

  const originalLane0Block = existingText.slice(
    existingText.indexOf('### Lane 0: Attack this plan'),
    existingText.indexOf('### Lane 1: Plan generator and catalog')
  );
  const originalLane5Block = existingText.slice(existingText.indexOf('### Lane 5: Integration'));
  for (const line of Object.values(lane0Lines)) {
    assert.ok(originalLane0Block.includes(line), `fixture is missing an expected Lane 0 line before patching: ${line}`);
  }
  for (const line of Object.values(lane5Lines)) {
    assert.ok(originalLane5Block.includes(line), `fixture is missing an expected Lane 5 line before patching: ${line}`);
  }

  const layout = {
    schemaVersion: 1,
    title: 'Lane Planner',
    planId: '2026-09-05-lane-planner',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: REAL_PLAN_FIXTURE,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'critic',
        title: 'Attack this plan',
        modelId: 'opus-5',
        effort: 'high',
        readOnly: true,
        dependsOn: [],
      },
      {
        id: 'L5',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        effort: 'high',
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        dependsOn: [],
      },
    ],
    overrides: [],
  };

  const { text, report } = renderLanesPatch(existingText, layout);
  assert.ok(report.updated.includes('L0'));
  assert.ok(report.updated.includes('L5'));
  assert.deepStrictEqual(report.flaggedMissing.sort(), ['L1', 'L2', 'L3', 'L4']);

  const patchedLane0Block = text.slice(
    text.indexOf('### Lane 0: Attack this plan'),
    text.indexOf('### Lane 1: Plan generator and catalog')
  );
  const patchedLane5Block = text.slice(text.indexOf('### Lane 5: Integration'));
  for (const line of Object.values(lane0Lines)) {
    assert.ok(patchedLane0Block.includes(line), `patch changed a Lane 0 line that should have an empty diff: ${line}`);
  }
  for (const line of Object.values(lane5Lines)) {
    assert.ok(patchedLane5Block.includes(line), `patch changed a Lane 5 line that should have an empty diff: ${line}`);
  }

  assertNoEmOrEnDash(text, 'renderLanesPatch real-plan-fixture output');
});

// ---------------------------------------------------------------------
// mergeSetupBlock: the coordinator's 2026-09-06 ruling on the five
// merge cases (fallback present; fallback absent; agents present;
// agents absent but the file has an Agents line; agents absent and the
// file has none). Exercised only through the public renderLanesPatch
// export, never by calling the internal function directly.
// ---------------------------------------------------------------------

function mergeCaseExistingText(setupBlockLines) {
  return [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer lane',
    '',
    ...setupBlockLines,
    '',
    'Work order:',
    '1. Do the work.',
    '',
  ].join('\n');
}

function mergeCaseLayoutLane(extra) {
  return {
    id: 'L0',
    role: 'writer',
    title: 'Writer lane',
    modelId: 'sonnet-5',
    effort: 'xhigh',
    reviewer: { modelId: 'sonnet-5', effort: 'high' },
    dependsOn: [],
    ...extra,
  };
}

function mergeCaseLayout(lane) {
  return {
    schemaVersion: 1,
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [lane],
    overrides: [],
  };
}

test('mergeSetupBlock case (a): a layout lane with fallback fully regenerates the Setup line and all three runtime rows with the new fallback segment', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high (fallback: Opus 5 · xhigh)',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane({ fallback: { modelId: 'haiku-4-5', effort: 'low' } }));

  const { text } = renderLanesPatch(existingText, layout);
  assert.ok(text.includes('Setup: Sonnet 5 · xhigh (fallback: Haiku 4.5 · low) · Lane: Claude · Review: controller'));
  assert.ok(text.includes('  Claude: Sonnet 5 · xhigh (fallback: Haiku 4.5 · low)'));
  assert.ok(text.includes('  Codex: (not used for this lane)'));
  assert.ok(text.includes('  Antigravity: (not used for this lane)'));
});

test('mergeSetupBlock case (a) with an extra indented line: a layout lane with fallback keeps the block\'s "  Note: spill status" line, and the three runtime rows are still regenerated', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    '  Note: spill status',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane({ fallback: { modelId: 'haiku-4-5', effort: 'low' } }));

  const { text } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'));

  // The extra line survives, exactly once, in the fallback-present
  // branch too (this branch used to drop it).
  assert.ok(lane0Block.includes('  Note: spill status'));
  assert.strictEqual(lane0Block.split('  Note: spill status').length - 1, 1, 'the extra line must not be duplicated');

  // The three runtime rows are still fully regenerated with the new
  // fallback segment, exactly as case (a) already asserts.
  assert.ok(text.includes('Setup: Sonnet 5 · xhigh (fallback: Haiku 4.5 · low) · Lane: Claude · Review: controller'));
  assert.ok(text.includes('  Claude: Sonnet 5 · xhigh (fallback: Haiku 4.5 · low)'));
  assert.ok(text.includes('  Codex: (not used for this lane)'));
  assert.ok(text.includes('  Antigravity: (not used for this lane)'));

  // The extra line lands after the three runtime rows and before
  // Worktree, the same place the no-fallback branch puts it.
  const antigravityIndex = lane0Block.indexOf('  Antigravity:');
  const noteIndex = lane0Block.indexOf('  Note:');
  const worktreeIndex = lane0Block.indexOf('Worktree:');
  assert.ok(antigravityIndex < noteIndex && noteIndex < worktreeIndex);
});

test('mergeSetupBlock case (b): a layout lane with no fallback updates its own runtime row to the new model and effort while keeping that row\'s fallback segment verbatim, keeps the other two runtime rows fully verbatim, and keeps the Setup line\'s existing fallback segment verbatim', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: none',
    '  Claude: Sonnet 5 · high (fallback: Opus 5 · xhigh)',
    '  Codex: gpt-5.6-sol · high (a hand written note the generator cannot reconstruct)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  // Setup line: model, effort, Lane, and Review update from the layout
  // (effort xhigh, Review controller since this lane now has a
  // reviewer), but the existing fallback segment survives.
  assert.ok(text.includes('Setup: Sonnet 5 · xhigh (fallback: Opus 5 · xhigh) · Lane: Claude · Review: controller'));
  // The lane's own runtime row (Claude, since this lane runs on
  // Claude): its model and effort now match the Setup line's new
  // effort, so the two never disagree, but its own fallback segment
  // survives verbatim.
  assert.ok(text.includes('  Claude: Sonnet 5 · xhigh (fallback: Opus 5 · xhigh)'));
  assert.ok(!text.includes('  Claude: Sonnet 5 · high (fallback: Opus 5 · xhigh)'));
  // The other two runtime rows: untouched, verbatim, including the
  // hand written Codex note the generator has no field for.
  assert.ok(text.includes('  Codex: gpt-5.6-sol · high (a hand written note the generator cannot reconstruct)'));
  assert.ok(text.includes('  Antigravity: (not used for this lane)'));
});

test('mergeSetupBlock: the lane\'s own runtime row updates to the new effort while the other two runtime rows stay byte for byte identical', () => {
  const claudeRowBefore = '  Claude: Sonnet 5 · high (fallback: Opus 5 · xhigh)';
  const codexRowBefore = '  Codex: gpt-5.6-sol · high (a hand written note the generator cannot reconstruct)';
  const antigravityRowBefore = '  Antigravity: gemini-3.1-pro-high · high (fallback: gemini-3.8-flash-high · high)';

  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high (fallback: Opus 5 · xhigh) · Lane: Claude · Review: controller',
    claudeRowBefore,
    codexRowBefore,
    antigravityRowBefore,
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);

  // The lane's own runtime (Claude) row changed: same fallback
  // segment, new effort (xhigh, from the layout).
  assert.ok(!text.includes(claudeRowBefore), 'the own-runtime row should have changed, but is still the old text');
  assert.ok(text.includes('  Claude: Sonnet 5 · xhigh (fallback: Opus 5 · xhigh)'));

  // The other two rows: byte for byte identical to what the file had
  // before patching.
  assert.ok(text.includes(codexRowBefore), 'the Codex row should not have changed');
  assert.ok(text.includes(antigravityRowBefore), 'the Antigravity row should not have changed');
});

// ---------------------------------------------------------------------
// F2: a genuine runtime switch in the no-fallback branch resets the
// runtime the lane is leaving behind, and drops a preserved fallback
// segment recorded against a primary model that is no longer this
// lane's model.
// ---------------------------------------------------------------------

test('mergeSetupBlock: a lane moved from Codex Luna (with a Sonnet fallback) to Sonnet 5 yields no Codex model row and no fallback equal to the primary', () => {
  const existingText = mergeCaseExistingText([
    'Setup: GPT-5.6 Luna · high (fallback: Sonnet 5 · high) · Lane: Codex · Review: controller',
    '  Claude: (not used for this lane)',
    '  Codex: GPT-5.6 Luna · high (fallback: Sonnet 5 · high)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  // mergeCaseLayoutLane()'s own default modelId is 'sonnet-5' (runtime
  // Claude), with no fallback field: exactly the "moved to Sonnet 5,
  // no fallback in the layout" scenario.
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'));

  // No Codex model row: the runtime this lane left behind resets to
  // the canonical placeholder.
  assert.ok(lane0Block.includes('  Codex: (not used for this lane)'));
  assert.ok(!lane0Block.includes('GPT-5.6 Luna'));

  // No fallback anywhere that would read as identical to the new
  // primary: the Setup line and the new own runtime (Claude) row both
  // render with no fallback segment at all.
  assert.ok(lane0Block.includes('Setup: Sonnet 5 · xhigh · Lane: Claude · Review: controller'));
  assert.ok(lane0Block.includes('  Claude: Sonnet 5 · xhigh'));
  assert.ok(!lane0Block.includes('(fallback: Sonnet 5'));
});

test('mergeSetupBlock: a runtime switch output never contains an em dash or an en dash', () => {
  const existingText = mergeCaseExistingText([
    'Setup: GPT-5.6 Luna · high (fallback: Sonnet 5 · high) · Lane: Codex · Review: controller',
    '  Claude: (not used for this lane)',
    '  Codex: GPT-5.6 Luna · high (fallback: Sonnet 5 · high)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());
  const { text } = renderLanesPatch(existingText, layout);
  assertNoEmOrEnDash(text, 'renderLanesPatch runtime-switch output');
});

test('mergeSetupBlock case (c1): a layout lane with agents emits "Agents: <agents>", replacing whatever the file had', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane({ agents: 'one Sonnet 5 read-only Claude subagent' }));

  const { text } = renderLanesPatch(existingText, layout);
  assert.ok(text.includes('Agents: one Sonnet 5 read-only Claude subagent'));
  assert.ok(!text.includes('Agents: none\n'));
});

test('mergeSetupBlock case (c2): a layout lane with no agents keeps the file\'s existing Agents line verbatim', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: a hand written note about this lane\'s subagent',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  assert.ok(text.includes("Agents: a hand written note about this lane's subagent"));
});

test('mergeSetupBlock case (c3): a layout lane with no agents, and no existing Agents line in the file, emits the "Agents: none" placeholder', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  assert.ok(text.includes('Agents: none'));
});

// ---------------------------------------------------------------------
// mergeSetupBlock: runtime rows are identified by their own leading
// label, not by array position (landing review finding, 2026-09-06).
// A file whose rows are reordered, or missing one, must never lose a
// row, duplicate one, or duplicate an unrelated line like Worktree.
// ---------------------------------------------------------------------

test('mergeSetupBlock: reordered runtime rows (Antigravity, Claude, Codex) merge to canonical order with all three preserved', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Antigravity: (not used for this lane)',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'));

  // Exactly one of each runtime row, in canonical order, regardless of
  // the file's own (reordered) row order.
  const claudeIndex = lane0Block.indexOf('  Claude:');
  const codexIndex = lane0Block.indexOf('  Codex:');
  const antigravityIndex = lane0Block.indexOf('  Antigravity:');
  assert.ok(claudeIndex !== -1 && codexIndex !== -1 && antigravityIndex !== -1, 'all three runtime rows must survive');
  assert.ok(claudeIndex < codexIndex && codexIndex < antigravityIndex, 'runtime rows must land in canonical order');
  assert.strictEqual(lane0Block.split('  Claude:').length - 1, 1, 'Claude row must not be duplicated');
  assert.strictEqual(lane0Block.split('  Codex:').length - 1, 1, 'Codex row must not be duplicated');
  assert.strictEqual(lane0Block.split('  Antigravity:').length - 1, 1, 'Antigravity row must not be duplicated');

  // Own runtime (Claude) updated to the new effort; the other two,
  // both already the placeholder, are unaffected either way.
  assert.ok(lane0Block.includes('  Claude: Sonnet 5 · xhigh'));
  assert.ok(lane0Block.includes('  Codex: (not used for this lane)'));
  assert.ok(lane0Block.includes('  Antigravity: (not used for this lane)'));
});

test('mergeSetupBlock: a block missing the Codex row gains exactly one canonical Codex placeholder and no duplicated Worktree line', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'));

  assert.strictEqual(lane0Block.split('  Codex:').length - 1, 1, 'exactly one Codex row must be added');
  assert.ok(lane0Block.includes('  Codex: (not used for this lane)'));
  assert.strictEqual(lane0Block.split('Worktree:').length - 1, 1, 'Worktree must not be duplicated');
  assert.ok(lane0Block.includes('Worktree: /Users/anthony/.claude/worktrees/a-plan/L0'));

  // Canonical order still holds, and Claude still updated to the new
  // effort.
  const claudeIndex = lane0Block.indexOf('  Claude:');
  const codexIndex = lane0Block.indexOf('  Codex:');
  const antigravityIndex = lane0Block.indexOf('  Antigravity:');
  assert.ok(claudeIndex < codexIndex && codexIndex < antigravityIndex);
  assert.ok(lane0Block.includes('  Claude: Sonnet 5 · xhigh'));
});

test('mergeSetupBlock: an extra unknown indented line inside the block is preserved after the runtime rows', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    '  Note: a hand written note the generator has no field for',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'));

  assert.ok(lane0Block.includes('  Note: a hand written note the generator has no field for'));
  assert.strictEqual(
    lane0Block.split('  Note: a hand written note the generator has no field for').length - 1,
    1,
    'the extra line must not be duplicated'
  );

  const antigravityIndex = lane0Block.indexOf('  Antigravity:');
  const noteIndex = lane0Block.indexOf('  Note:');
  const worktreeIndex = lane0Block.indexOf('Worktree:');
  assert.ok(
    antigravityIndex < noteIndex && noteIndex < worktreeIndex,
    'the extra line must land after the three runtime rows and before Worktree'
  );
});

test('the setup block ends at the last keyed line: two indented numbered lines directly after Hygiene: with no blank line stay put, unchanged, and are not folded into the merged block', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)',
    '  1. Do the first indented thing.',
    '  2. Do the second indented thing.',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text, report } = renderLanesPatch(existingText, layout);
  const lane0Block = text.slice(text.indexOf('### Lane 0:'), text.indexOf('Work order:'));

  // The two indented lines are still directly after Hygiene:, byte for
  // byte, exactly where the file had them, and never duplicated.
  const hygieneThenIndentedLines = [
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback: the Opus 5.5 controller does it itself)',
    '  1. Do the first indented thing.',
    '  2. Do the second indented thing.',
  ].join('\n');
  assert.ok(
    lane0Block.includes(hygieneThenIndentedLines),
    'the two indented lines must stay directly after Hygiene:, unchanged'
  );
  assert.strictEqual(
    lane0Block.split('Do the first indented thing.').length - 1,
    1,
    'the first indented line must not be duplicated'
  );
  assert.strictEqual(
    lane0Block.split('Do the second indented thing.').length - 1,
    1,
    'the second indented line must not be duplicated'
  );

  // They were never folded into the merged setup block as "extras":
  // they do not appear between the runtime rows and Worktree.
  const runtimeToWorktree = lane0Block.slice(lane0Block.indexOf('  Claude:'), lane0Block.indexOf('Worktree:'));
  assert.ok(!runtimeToWorktree.includes('indented thing'), 'the indented lines must not be pulled into the block');

  // The lane is still patched normally.
  assert.deepStrictEqual(report.updated, ['L0']);
});

// ---------------------------------------------------------------------
// renderWorkOrder
// ---------------------------------------------------------------------

test('renderWorkOrder renders the preamble, the lane block exactly as renderNewPlan would emit it, the allowlist block, and the envelope\'s absolute paths', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const planPath = '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md';
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, planPath, runTreePath);

  // The marker line is always the very first line.
  assert.ok(text.startsWith(ORDER_MARKER + '\n\n'));

  // Preamble: where you are, hard rules including the no dash rule,
  // required completion output.
  assert.match(text, /# Work order: Lane Planner, Lane 1: Plan generator and catalog\n/);
  assert.match(text, /## Where you are\n/);
  assert.ok(text.includes(`- Working location: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1.`));
  assert.match(text, /## Hard rules\n/);
  assert.ok(text.includes('Never write the em dash (U+2014) or en dash (U+2013)'));
  assert.match(text, /## Required completion output\n/);
  assert.ok(text.includes('## COMPLETION'));

  // The lane block, exactly as renderNewPlan would emit it for this lane.
  assert.ok(text.includes('### Lane 1: Plan generator and catalog'));
  assert.ok(text.includes('Setup: Gemini 3.8 Flash · high · Lane: Antigravity · Review: controller'));
  assert.ok(text.includes('  Antigravity: Gemini 3.8 Flash · high'));
  assert.ok(text.includes('Worktree: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1'));
  // independent names the lane's own reviewer (Sonnet 5 · high),
  // per finding D's fix in independentLineFor.
  assert.ok(
    text.includes('Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Sonnet 5 · high')
  );
  assert.ok(text.includes('Work order:\n\n(empty work-order stub, fill in before this lane runs)'));

  // The allowlist block.
  assert.ok(text.includes('```allowlist'));
  assert.ok(text.includes('# Lane 1 owns these paths.'));
  assert.ok(
    text.includes('/Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1/dashboard/lane-planner/catalog.js')
  );

  // The execution envelope, with absolute paths.
  assert.match(text, /#### Execution envelope\n/);
  assert.ok(text.includes(`- Read first: ${planPath}`));
  assert.ok(text.includes(`- Record file: ${runTreePath}/lanes/L1.md`));
});

// ---------------------------------------------------------------------
// Finding 2 (2026-09-06 completion review): a critic, researcher, or
// integration lane's work order must not tell it to `cd` into a
// non-path ("none (read-only)", "shared, single writer"), must not
// call a read-only lane "the implementation writer" with an empty
// allowlist, and must not give the integration lane a Hard rule 2 that
// forbids its own job.
// ---------------------------------------------------------------------

test('renderWorkOrder for a read-only critic lane names a real location, its critique file, and never emits a bogus cd target', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L0');
  const planPath = '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md';
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, planPath, runTreePath);

  assert.ok(text.includes('You are the critic for Lane 0. You run as the lane\'s declared critic.'));
  assert.ok(
    text.includes(
      `- Working location: none. This is a read-only lane: you read the plan and the repositories in place, and write only your own ${runTreePath}/lanes/L0.md critique file into the run tree. You check out no worktree and run no write commands.`
    )
  );
  assert.ok(!text.includes('cd none'));
  assert.ok(!text.includes('implementation writer'));
});

test('renderWorkOrder for a read-only researcher lane names its research notes file, not a critique', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L2');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(text.includes('You are the researcher for Lane 2. You run as the lane\'s declared researcher.'));
  assert.ok(
    text.includes(
      `write only your own ${runTreePath}/lanes/L2.md research notes file into the run tree`
    )
  );
  assert.ok(!text.includes('cd none'));
});

test('renderWorkOrder for the integration lane names the real project root as its location, never a bogus cd target, and Hard rule 2 grants it the git and deploy commands instead of forbidding them', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L9');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(
      "You are the integration writer for Lane 9. You run as the lane's declared writer, the single writer in the project root and the one lane allowed to merge, commit, and deploy."
    )
  );
  assert.ok(
    text.includes(
      "- Working location: /Users/anthony/Projects, the project root itself. You are the single writer there for this lane: use absolute paths for every read, write, and edit, and prefix every command with `cd /Users/anthony/Projects &&`. You are the one lane allowed to merge, commit, and deploy."
    )
  );
  assert.ok(!text.includes('cd shared, single writer'));
  assert.ok(
    text.includes(
      "2. You are the one lane allowed to run git commit, push, merge, checkout, stash, reset, worktree, and deploy or restart commands: that is this lane's job, and every other lane is forbidden them."
    )
  );
  assert.ok(!text.includes('2. Never run git commit'));
});

test('renderWorkOrder for an ordinary writer lane keeps the exact worktree-based location sentence and forbidding Hard rule 2, byte identical to before finding 2', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(
      "You are the implementation writer for Lane 1. You run as the lane's declared writer. Read this whole order before editing."
    )
  );
  assert.ok(
    text.includes(
      '- Working location: /Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1. Your shell does not start there: use absolute paths for every read, write, and edit, and prefix every command with `cd /Users/anthony/.claude/worktrees/2026-09-05-lane-planner-test/L1 &&`.'
    )
  );
  assert.ok(text.includes('2. Never run git commit, push, merge, checkout, stash, reset, worktree, or any deploy or restart command.'));
  assert.ok(text.includes('1. Create or edit only the files in your allowlist block. Everything else is protected.'));
  assert.ok(text.includes('- In scope: only the allowlisted files above'));
});

// ---------------------------------------------------------------------
// Wave 1 round 7 finding 1 (2026-09-06 completion review): worktreePathFor
// now renders an imported lane's own Worktree line verbatim (finding
// H-A), so a writer lane whose plan names a "shared, single writer
// (...)" note - real prose, not a shell path - reached
// whereYouAreLocationLineFor's cd sentence unchanged. cdTargetFor falls
// back to the project root for that shape, or the standard per-lane
// worktree path for anything else not already absolute, while the
// displayed "Working location:" text and the plan's own Worktree: line
// both keep the verbatim note.
// ---------------------------------------------------------------------

test('finding 1 (wave 1 round 7): a shared-worktree writer lane imported from the real follow-ups plan (Lane 4) gets an absolute cd target while its Working location text and patched Worktree line stay the verbatim note', () => {
  const fixturePath = join(FIXTURES_DIR, 'followups-plan.md');
  const originalText = readFileSync(fixturePath, 'utf8');
  const parsed = parsePlanLanes(originalText);
  const layout = layoutFromParsedPlan(parsed, {
    existingPlanPath: fixturePath,
    targetDocsDir: '/Users/anthony/Projects/docs',
  });
  const lane = layout.lanes.find((l) => l.id === 'L4');
  assert.ok(lane, 'expected Lane 4 in the follow-ups fixture');
  assert.equal(lane.role, 'writer');
  assert.match(lane.worktree, /^shared, single writer\b/, 'expected Lane 4\'s own verbatim shared-writer note');

  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-06-lane-planner-followups';
  const order = renderWorkOrder(layout, lane, '/Users/anthony/Projects/docs/PLAN-lane-planner-followups.md', runTreePath);

  const locationLine = order.split('\n').find((l) => l.startsWith('- Working location:'));
  assert.ok(locationLine, 'expected a Working location bullet');
  // The displayed location still names the real, verbatim note.
  assert.match(locationLine, /^- Working location: shared, single writer \(\/Users\/anthony\/\.claude on main/);
  // The cd target inside it is a real absolute path, not the prose note.
  const cdMatch = /`cd (.+?) &&`/.exec(locationLine);
  assert.ok(cdMatch, 'expected a `cd <path> &&` command in the location line');
  assert.ok(cdMatch[1].startsWith('/'), `expected an absolute cd target, got: ${cdMatch[1]}`);
  assert.equal(cdMatch[1], '/Users/anthony/Projects', 'expected the project root as the fallback cd target');
  assert.ok(!order.includes('cd shared, single writer'), 'the cd target itself must never be the prose note');

  // The plan's own Worktree: line for Lane 4 is untouched by a patch.
  const { text: patchedText } = renderLanesPatch(originalText, layout);
  const originalWorktreeLine = originalText
    .split('\n')
    .find((l) => l === 'Worktree: shared, single writer (/Users/anthony/.claude on main, claude-config repo; pre-existing dirty settings.json and scheduled-tasks/ left alone)');
  assert.ok(originalWorktreeLine, 'expected to find Lane 4\'s exact original Worktree line in the fixture');
  assert.ok(patchedText.includes(originalWorktreeLine), 'expected Lane 4\'s Worktree line to patch back byte identical');
});

// ---------------------------------------------------------------------
// Wave 1 round 7 finding 2 (2026-09-06 completion review): workOrderIntroFor
// used to key its read-only branch on `lane.readOnly` alone, while Hard
// rule 1 (workOrderPreambleFor) and the In scope line (inScopeLineFor)
// both key the same distinction on `lane.role`. layoutFromParsedPlan only
// ever sets `readOnly` for a critic lane (never a researcher), so an
// imported researcher lane got the plain "implementation writer" intro
// sitting above its own researcher-worded Hard rule 1 and In scope line.
// ---------------------------------------------------------------------

test('finding 2 (wave 1 round 7): renderWorkOrder gives a researcher lane the researcher intro even when it carries no readOnly flag, matching Hard rule 1 and the In scope line', () => {
  // Shaped exactly as layoutFromParsedPlan leaves a reconstructed
  // researcher lane: role researcher, no readOnly field at all (only a
  // critic gets that field set - see layoutFromParsedPlan's own note).
  const layout = {
    schemaVersion: 1,
    title: 'Lane Planner',
    planId: '2026-09-06-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    existingPlanPath: '/Users/anthony/Projects/docs/PLAN-test.md',
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      { id: 'L2', role: 'researcher', title: 'Live pool research', modelId: 'gemini-3.8-flash', effort: 'high', dependsOn: [] },
    ],
    overrides: [],
  };
  const lane = layout.lanes[0];
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-06-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes('You are the researcher for Lane 2. You run as the lane\'s declared researcher. Read this whole order before you begin.'),
    'expected the researcher intro even though this lane carries no readOnly flag'
  );
  assert.ok(!text.includes('implementation writer'), 'must never fall through to the plain writer intro');
  assert.ok(
    text.includes(`1. Write only your own ${runTreePath}/lanes/L2.md research notes file. Everything else is protected.`),
    'expected Hard rule 1 to still name the research notes file'
  );
  assert.ok(
    text.includes(`- In scope: only your own ${runTreePath}/lanes/L2.md research notes file`),
    'expected the In scope line to name the same research notes file as the intro and Hard rule 1'
  );
});

// ---------------------------------------------------------------------
// Finding B (wave 1 round 5, 2026-09-06 completion review): a critic,
// researcher, or integration lane renders no allowlist block, so Hard
// rule 1 and the "In scope" envelope line must not point at one.
// ---------------------------------------------------------------------

test('renderWorkOrder for a read-only critic lane: Hard rule 1 and In scope name its own critique file, not the allowlist block', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L0');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(`1. Write only your own ${runTreePath}/lanes/L0.md critique file. Everything else is protected.`)
  );
  assert.ok(text.includes(`- In scope: only your own ${runTreePath}/lanes/L0.md critique file`));
  assert.ok(!text.includes('1. Create or edit only the files in your allowlist block'));
  assert.ok(!text.includes('In scope: only the allowlisted files above'));
});

test('renderWorkOrder for a read-only researcher lane: Hard rule 1 and In scope name its own research notes file', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L2');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(`1. Write only your own ${runTreePath}/lanes/L2.md research notes file. Everything else is protected.`)
  );
  assert.ok(text.includes(`- In scope: only your own ${runTreePath}/lanes/L2.md research notes file`));
  assert.ok(!text.includes('1. Create or edit only the files in your allowlist block'));
  assert.ok(!text.includes('In scope: only the allowlisted files above'));
});

test('renderWorkOrder for the integration lane: Hard rule 1 and In scope name the project root as the single writer merging the lane branches', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L9');
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(
      "1. You are the single writer in /Users/anthony/Projects, merging every lane's branch there. Everything else is protected."
    )
  );
  assert.ok(text.includes('- In scope: /Users/anthony/Projects, as the single writer merging the lane branches'));
  assert.ok(!text.includes('1. Create or edit only the files in your allowlist block'));
  assert.ok(!text.includes('In scope: only the allowlisted files above'));
});

test('renderWorkOrder is deterministic: the same inputs render the same text on repeated calls', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const planPath = '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md';
  const runTreePath = '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test';

  const first = renderWorkOrder(layout, lane, planPath, runTreePath);
  const second = renderWorkOrder(layout, lane, planPath, runTreePath);
  assert.strictEqual(first, second);
});

test('renderWorkOrder output never contains an em dash or an en dash', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md',
    '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test'
  );
  assertNoEmOrEnDash(text, 'renderWorkOrder output');
});

// ---------------------------------------------------------------------
// F4: WORK_ORDER_PREAMBLE as a function of the layout's own project
// root and the call's own runTreePath/lane id, rather than this
// project's hardcoded runs folder, data folder, and port.
// ---------------------------------------------------------------------

test('renderWorkOrder, for an ai-usage-dashboard layout, keeps the data folder and port clause and names the real runTreePath and lane id in Hard rule 3', () => {
  const layout = {
    title: 'Ai Usage Dashboard Work',
    targetDocsDir: '/Users/anthony/Projects/ai-usage-dashboard/docs',
    lanes: [
      { id: 'L2', role: 'writer', title: 'Some lane', modelId: 'sonnet-5', effort: 'high', dependsOn: [] },
    ],
  };
  const lane = layout.lanes[0];
  const runTreePath = '/Users/anthony/Projects/ai-usage-dashboard/docs/runs/2026-09-06-some-plan';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(
      'Never run git commit, push, merge, checkout, stash, reset, worktree, or any deploy or restart command. Never touch /Users/anthony/Projects/ai-usage-dashboard/data/ or the live collector on port 8990 except GET requests.'
    )
  );
  assert.ok(
    text.includes(`Do not edit anything under ${runTreePath} except your own lanes/L2.md record file.`)
  );
});

test('renderWorkOrder, for a layout on a different project, drops the data folder and port clause entirely and still names the real runTreePath and lane id', () => {
  const layout = {
    title: 'Some Other App',
    targetDocsDir: '/Users/anthony/Projects/some-other-app/docs',
    lanes: [
      { id: 'L0', role: 'writer', title: 'Some lane', modelId: 'sonnet-5', effort: 'high', dependsOn: [] },
    ],
  };
  const lane = layout.lanes[0];
  const runTreePath = '/Users/anthony/Projects/some-other-app/docs/runs/2026-09-06-some-plan';

  const text = renderWorkOrder(layout, lane, '/a/PLAN.md', runTreePath);

  assert.ok(
    text.includes(
      '2. Never run git commit, push, merge, checkout, stash, reset, worktree, or any deploy or restart command.\n'
    )
  );
  assert.ok(!text.includes('data/'));
  assert.ok(!text.includes('port 8990'));
  assert.ok(
    text.includes(`Do not edit anything under ${runTreePath} except your own lanes/L0.md record file.`)
  );
});

test('WORK_ORDER_PREAMBLE is the fixed ai-usage-dashboard rendering, with the data folder and port clause kept and the runTreePath/lane id left as literal placeholders', () => {
  assert.ok(
    WORK_ORDER_PREAMBLE.includes(
      'Never touch /Users/anthony/Projects/ai-usage-dashboard/data/ or the live collector on port 8990 except GET requests.'
    )
  );
  assert.ok(WORK_ORDER_PREAMBLE.includes('Do not edit anything under <runTreePath> except your own lanes/<id>.md record file.'));
  assertNoEmOrEnDash(WORK_ORDER_PREAMBLE, 'WORK_ORDER_PREAMBLE');
});

// ---------------------------------------------------------------------
// F1: the ORDER_MARKER line, and update-mode lane block reproduction
// from the current plan file's own hand written block.
// ---------------------------------------------------------------------

test('renderWorkOrder always starts with the exact ORDER_MARKER line', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md',
    '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test'
  );
  assert.strictEqual(
    ORDER_MARKER,
    '<!-- generated by lane planner; edit freely, the marker line is what allows the next write to refresh this file -->'
  );
  assert.ok(text.startsWith(ORDER_MARKER + '\n'));
});

test('renderWorkOrder in new mode (no options) still emits the generated stub lane block, starting with the marker', () => {
  const layout = sampleLayout();
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-2026-09-05-lane-planner-test.md',
    '/Users/anthony/Projects/docs/runs/2026-09-05-lane-planner-test'
  );
  assert.ok(text.startsWith(ORDER_MARKER));
  assert.ok(text.includes('Work order:\n\n(empty work-order stub, fill in before this lane runs)'));
});

test('renderWorkOrder in update mode reproduces the matched lane\'s full hand written block from the current plan file instead of the stub', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingPlanText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const lane = layout.lanes.find((l) => l.id === 'L1');

  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-sample-plan.md',
    '/Users/anthony/Projects/docs/runs/sample-plan',
    { existingPlanText }
  );

  // Starts with the marker, exactly as in new mode.
  assert.ok(text.startsWith(ORDER_MARKER + '\n\n'));

  // The Lane block section carries the file's own hand written prose
  // and its own Setup line (medium effort in the layout is irrelevant
  // here: the whole block is reproduced verbatim from the file), not
  // the generated stub.
  assert.ok(
    text.includes(
      'The pure module layer: no server, no DOM, no network. This is the lane the other two build against. This whole paragraph sits between the header and the Setup line and must survive untouched.'
    )
  );
  assert.ok(text.includes('Setup: Sonnet 5 · high · Lane: Claude · Review: controller'));
  assert.ok(
    text.includes(
      'Acceptance criteria that must survive untouched: the module exports MODELS, ROLES, DEFAULTS, PRESETS, exactly as named in Settled interfaces.'
    )
  );
  assert.ok(text.includes('Work order:\n1. Write catalog.js with the model catalog.\n2. Write the tests.'));
  assert.ok(!text.includes('(empty work-order stub, fill in before this lane runs)'));

  // The block ends where the file's own Lane 1 block ends: nothing
  // from Lane 2 leaks in.
  assert.ok(!text.includes('A retired research lane'));
});

test('renderWorkOrder in update mode falls back to the generated stub when the plan file has no matching lane block', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingPlanText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const lane = layout.lanes.find((l) => l.id === 'L3'); // not present in the fixture file

  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-sample-plan.md',
    '/Users/anthony/Projects/docs/runs/sample-plan',
    { existingPlanText }
  );

  assert.ok(text.startsWith(ORDER_MARKER));
  assert.ok(text.includes('### Lane 3: New research lane'));
  assert.ok(text.includes('Work order:\n\n(empty work-order stub, fill in before this lane runs)'));
});

test('renderWorkOrder output never contains an em dash or an en dash (update mode reproduced block)', () => {
  const layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const existingPlanText = readFileSync(join(FIXTURES_DIR, 'sample-existing-plan.md'), 'utf8');
  const lane = layout.lanes.find((l) => l.id === 'L1');
  const text = renderWorkOrder(
    layout,
    lane,
    '/Users/anthony/Projects/docs/PLAN-sample-plan.md',
    '/Users/anthony/Projects/docs/runs/sample-plan',
    { existingPlanText }
  );
  assertNoEmOrEnDash(text, 'renderWorkOrder update-mode output');
});

// ---------------------------------------------------------------------
// F3: SETUP_FALLBACK_SEGMENT_RE-equivalent extraction balances nested
// parentheses instead of stopping at the note's own first close paren.
// ---------------------------------------------------------------------

test('mergeSetupBlock keeps a Setup line fallback note whose own text carries a nested parenthesis, whole, byte for byte', () => {
  const existingText = mergeCaseExistingText([
    'Setup: Sonnet 5 · high (fallback: none (pool full) until Thu) · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high (fallback: none (pool full) until Thu)',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
  ]);
  const layout = mergeCaseLayout(mergeCaseLayoutLane());

  const { text } = renderLanesPatch(existingText, layout);

  assert.ok(
    text.includes(
      'Setup: Sonnet 5 · xhigh (fallback: none (pool full) until Thu) · Lane: Claude · Review: controller'
    )
  );
  assert.ok(text.includes('  Claude: Sonnet 5 · xhigh (fallback: none (pool full) until Thu)'));
});

// ---------------------------------------------------------------------
// catalog PRESETS carry a fallback for each writer
// ---------------------------------------------------------------------

test('PRESETS "Last run shape" gives every writer slot a Gemini 3.8 Flash · high fallback, and gives the critic and integration slots none', () => {
  const preset = PRESETS.find((p) => p.id === 'last-run-shape');
  assert.ok(preset, 'last-run-shape preset not found');

  const writers = preset.lanes.filter((lane) => lane.role === ROLES.WRITER);
  assert.ok(writers.length > 0);
  for (const writer of writers) {
    assert.deepStrictEqual(writer.fallback, { modelId: 'gemini-3.8-flash', effort: 'high' });
  }

  const critic = preset.lanes.find((lane) => lane.role === ROLES.CRITIC);
  assert.strictEqual(critic.fallback, null);

  const integration = preset.lanes.find((lane) => lane.role === ROLES.INTEGRATION);
  assert.strictEqual(integration.fallback, null);
});

// ---------------------------------------------------------------------
// parsePlanLanes and layoutFromParsedPlan behavior tests
// ---------------------------------------------------------------------

test('parsePlanLanes parses the real Lane Planner plan fixture into six lanes with the right roles and no fenced samples', () => {
  const text = readFileSync(REAL_PLAN_FIXTURE, 'utf8');
  const parsed = parsePlanLanes(text);

  assert.strictEqual(parsed.title, 'Lane Planner');
  assert.strictEqual(parsed.runner, 'coordinator');
  assert.deepStrictEqual(parsed.warnings, []);
  assert.strictEqual(parsed.lanes.length, 6);

  assert.deepStrictEqual(parsed.lanes.map((l) => l.id), ['L0', 'L1', 'L2', 'L3', 'L4', 'L5']);
  assert.deepStrictEqual(parsed.lanes.map((l) => l.number), ['0', '1', '2', '3', '4', '5']);
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.role),
    ['critic', 'writer', 'writer', 'writer', 'writer', 'integration']
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.modelId),
    ['opus-5', 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.8-flash', 'fable-5-1']
  );

  // Assert no fenced samples (e.g. L<N>, Lane 7, Lane 9) were parsed
  const allIds = parsed.lanes.map((l) => l.id);
  assert.ok(!allIds.includes('L<N>'), 'fenced placeholder L<N> was parsed');
  assert.ok(!allIds.includes('L7'), 'fenced example L7 was parsed');
  assert.ok(!allIds.includes('L9'), 'fenced or appendix L9 was parsed');

  // Verify Lane 0 (Critic)
  const l0 = parsed.lanes[0];
  assert.strictEqual(l0.id, 'L0');
  assert.strictEqual(l0.title, 'Attack this plan');
  assert.strictEqual(l0.role, 'critic');
  assert.strictEqual(l0.modelId, 'opus-5');
  assert.strictEqual(l0.effort, 'high');
  assert.deepStrictEqual(l0.fallback, { modelId: 'opus-5', effort: 'xhigh' });
  assert.strictEqual(l0.runtime, 'Claude');
  assert.strictEqual(l0.reviewTier, 'none');
  assert.strictEqual(l0.worktree, 'none (read-only)');
  assert.deepStrictEqual(l0.dependsOn, []);
  assert.strictEqual(l0.reviewer, null);
  assert.strictEqual(l0.completionReviewer, null);
  assert.strictEqual(l0.hasWorkOrder, true);

  // Verify Lane 1 (Writer)
  const l1 = parsed.lanes[1];
  assert.strictEqual(l1.id, 'L1');
  assert.strictEqual(l1.title, 'Plan generator and catalog');
  assert.strictEqual(l1.role, 'writer');
  assert.strictEqual(l1.modelId, 'gemini-3.8-flash');
  assert.strictEqual(l1.effort, 'high');
  assert.deepStrictEqual(l1.fallback, { modelId: 'sonnet-5', effort: 'high' });
  assert.strictEqual(l1.runtime, 'Antigravity');
  assert.strictEqual(l1.reviewTier, 'controller');
  assert.deepStrictEqual(l1.reviewer, { modelId: 'opus-5', effort: 'high' });
  assert.strictEqual(l1.completionReviewer, null);
  assert.strictEqual(l1.hasWorkOrder, true);
  assert.strictEqual(l1.ownedPaths.length, 6);
  assert.ok(
    l1.ownedPaths.includes(
      '/Users/anthony/.claude/worktrees/2026-09-05-lane-planner/L1/dashboard/lane-planner/catalog.js'
    )
  );

  // Verify Lane 5 (Integration)
  const l5 = parsed.lanes[5];
  assert.strictEqual(l5.id, 'L5');
  assert.strictEqual(l5.title, 'Integration');
  assert.strictEqual(l5.role, 'integration');
  assert.strictEqual(l5.modelId, 'fable-5-1');
  assert.strictEqual(l5.effort, 'high');
  assert.deepStrictEqual(l5.fallback, { modelId: 'opus-5', effort: 'high' });
  assert.strictEqual(l5.runtime, 'Claude');
  assert.strictEqual(l5.reviewTier, 'controller + independent');
  assert.deepStrictEqual(l5.completionReviewer, { modelId: 'opus-5', effort: 'high' });
  assert.strictEqual(l5.reviewer, null);
  assert.deepStrictEqual(l5.dependsOn, ['L0', 'L1', 'L2', 'L3', 'L4']);
  assert.strictEqual(l5.hasWorkOrder, true);
});

test('round trip test: renderNewPlan then parsePlanLanes returns the same lanes (ids, models, efforts, fallbacks, dependsOn, ownedPaths)', () => {
  const layout = {
    schemaVersion: 1,
    title: 'Round Trip Plan',
    planId: 'round-trip-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'critic',
        title: 'Attack this plan',
        modelId: 'opus-5',
        effort: 'high',
        readOnly: true,
        dependsOn: [],
        fallback: { modelId: 'sonnet-5', effort: 'high' },
      },
      {
        id: 'L1',
        role: 'writer',
        title: 'First writer lane',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        fallback: { modelId: 'sonnet-5', effort: 'high' },
        ownedPaths: ['/Users/anthony/Projects/docs/file-a.js', '/Users/anthony/Projects/docs/file-b.js'],
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: [],
      },
      {
        id: 'L2',
        role: 'writer',
        title: 'Second writer lane',
        modelId: 'gpt-5.6-luna',
        effort: 'high',
        fallback: null,
        ownedPaths: [],
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: ['L0'],
      },
      {
        id: 'L3',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        effort: 'high',
        fallback: null,
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        hygiene: 'gemini-3.8-flash-low',
        dependsOn: ['L0', 'L1', 'L2'],
      },
    ],
    overrides: [],
  };

  const planText = renderNewPlan(layout);
  const parsed = parsePlanLanes(planText);

  assert.strictEqual(parsed.title, 'Round Trip Plan');
  assert.strictEqual(parsed.runner, 'coordinator');
  assert.deepStrictEqual(parsed.warnings, []);
  assert.strictEqual(parsed.lanes.length, 4);

  // Exact fields required by acceptance criteria: ids, models, efforts, fallbacks, dependsOn, ownedPaths
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.id),
    ['L0', 'L1', 'L2', 'L3']
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.modelId),
    ['opus-5', 'gemini-3.8-flash', 'gpt-5.6-luna', 'fable-5-1']
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.effort),
    ['high', 'high', 'high', 'high']
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.fallback),
    [{ modelId: 'sonnet-5', effort: 'high' }, { modelId: 'sonnet-5', effort: 'high' }, null, null]
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.dependsOn),
    [[], [], ['L0'], ['L0', 'L1', 'L2']]
  );
  assert.deepStrictEqual(
    parsed.lanes.map((l) => l.ownedPaths),
    [[], ['/Users/anthony/Projects/docs/file-a.js', '/Users/anthony/Projects/docs/file-b.js'], [], []]
  );
});

test('layoutFromParsedPlan creates an update mode Layout JSON object preserving parsed lane ids', () => {
  const layout = {
    schemaVersion: 1,
    title: 'Round Trip Plan',
    planId: 'round-trip-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'critic',
        title: 'Attack this plan',
        modelId: 'opus-5',
        effort: 'high',
        readOnly: true,
        dependsOn: [],
        fallback: null,
      },
      {
        id: 'L1',
        role: 'writer',
        title: 'Writer lane',
        modelId: 'gemini-3.8-flash',
        effort: 'high',
        fallback: { modelId: 'sonnet-5', effort: 'high' },
        ownedPaths: ['/Users/anthony/Projects/docs/catalog.js'],
        reviewer: { modelId: 'sonnet-5', effort: 'high' },
        dependsOn: [],
      },
      {
        id: 'L2',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        effort: 'high',
        fallback: null,
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        hygiene: 'gemini-3.8-flash-low',
        dependsOn: ['L0', 'L1'],
      },
    ],
    overrides: [],
  };

  const planText = renderNewPlan(layout);
  const parsed = parsePlanLanes(planText);

  const targetPath = '/Users/anthony/Projects/docs/PLAN-round-trip-test.md';
  const reconstructed = layoutFromParsedPlan(parsed, {
    title: 'Custom Title',
    planId: 'round-trip-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    existingPlanPath: targetPath,
  });

  assert.strictEqual(reconstructed.schemaVersion, 2);
  assert.strictEqual(reconstructed.mode, 'update');
  assert.strictEqual(reconstructed.title, 'Custom Title');
  assert.strictEqual(reconstructed.planId, 'round-trip-test');
  assert.strictEqual(reconstructed.targetDocsDir, '/Users/anthony/Projects/docs');
  assert.strictEqual(reconstructed.existingPlanPath, targetPath);
  assert.strictEqual(reconstructed.runner, 'coordinator');
  assert.deepStrictEqual(reconstructed.coordinator, { modelId: 'fable-5-1' });
  assert.deepStrictEqual(reconstructed.overrides, []);

  assert.deepStrictEqual(
    reconstructed.lanes.map((l) => l.id),
    ['L0', 'L1', 'L2']
  );
  assert.strictEqual(reconstructed.lanes[0].readOnly, true);
  assert.deepStrictEqual(reconstructed.lanes[1].ownedPaths, ['/Users/anthony/Projects/docs/catalog.js']);
  assert.deepStrictEqual(reconstructed.lanes[1].fallback, { modelId: 'sonnet-5', effort: 'high' });
  assert.strictEqual(reconstructed.lanes[2].role, 'integration');
  assert.deepStrictEqual(reconstructed.lanes[2].completionReviewer, { modelId: 'opus-5', effort: 'high' });
});

test('renderLanesPatch is byte stable for a no newline Teams last section', () => {
  const prefix = '# Teams Last Section Test\n\n## Lanes\n\nRunner: coordinator\n\n';
  const oldLayout = {
    schemaVersion: 2,
    title: 'Teams Last Section Test',
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: 'old mandate',
      members: [],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [],
    overrides: [],
    runner: 'coordinator',
  };
  const layout = {
    ...oldLayout,
    teams: [{ ...oldLayout.teams[0], mandate: 'new mandate' }],
  };
  const withTrailingNewline = prefix + renderTeamsSection(oldLayout);
  const withoutTrailingNewline = withTrailingNewline.replace(/\n$/, '');

  const first = renderLanesPatch(withoutTrailingNewline, layout).text;
  const second = renderLanesPatch(first, layout).text;
  assert.strictEqual(first, second);

  const trailingResult = renderLanesPatch(withTrailingNewline, layout).text;
  assert.strictEqual(trailingResult, prefix + renderTeamsSection(layout) + '\n');
});

test('parsePlanLanes returns Teams data for layout reconstruction', () => {
  const text = readFileSync(join(FIXTURES_DIR, 'teams-no-lanes.md'), 'utf8');
  const parsed = parsePlanLanes(text);

  assert.strictEqual(parsed.teams.length, 1);
  assert.strictEqual(parsed.teams[0].id, 'build');
  assert.strictEqual(parsed.teams[0].name, 'Build');
  assert.strictEqual(parsed.teams[0].mandate, 'build the plan');

  const layout = layoutFromParsedPlan(parsed);
  assert.strictEqual(layout.teams.length, 1);
  assert.strictEqual(layout.teams[0].id, 'build');
  assert.strictEqual(layout.teams[0].name, 'Build');
  assert.strictEqual(layout.teams[0].mandate, 'build the plan');
  assert.strictEqual(layout.teams.some((team) => team.id === 'all-lanes'), false);
});

test('parsePlanLanes maps unknown model labels to modelId null and pushes warnings', () => {
  const planText = [
    '# Test Unknown Model',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Mystery writer',
    '',
    'Setup: Super-Model-X · high · Lane: Claude · Review: controller',
    '  Claude: Super-Model-X · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 1);
  const lane = parsed.lanes[0];
  assert.strictEqual(lane.id, 'L0');
  assert.strictEqual(lane.modelId, null);
  assert.strictEqual(lane.effort, 'high');
  assert.strictEqual(lane.title, 'Mystery writer');
  assert.ok(parsed.warnings.some((w) => w.includes('Super-Model-X')), 'missing warning about Super-Model-X');

  const layout = layoutFromParsedPlan(parsed);
  assert.strictEqual(layout.lanes[0].modelId, null);
  assert.strictEqual(layout.lanes[0].title, 'Mystery writer');
});

test('parsePlanLanes handles unknown fallback models by setting fallback modelId null and warning', () => {
  const planText = [
    '# Test Unknown Fallback',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer with bad fallback',
    '',
    'Setup: Sonnet 5 · high (fallback: Mystery-Model · low) · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high (fallback: Mystery-Model · low)',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 1);
  const lane = parsed.lanes[0];
  assert.strictEqual(lane.modelId, 'sonnet-5');
  assert.deepStrictEqual(lane.fallback, { modelId: null, effort: 'low' });
  assert.ok(parsed.warnings.some((w) => w.includes('Mystery-Model')), 'missing warning about Mystery-Model');
});

test('parsePlanLanes ignores fenced examples and appendix sections outside ## Lanes', () => {
  const text = readFileSync(join(FIXTURES_DIR, 'fenced-and-appendix-plan.md'), 'utf8');
  const parsed = parsePlanLanes(text);

  assert.strictEqual(parsed.runner, 'fresh-chats');
  assert.deepStrictEqual(parsed.lanes.map((l) => l.id), ['L0', 'L1']);

  const allReported = parsed.lanes.map((l) => l.id);
  assert.ok(!allReported.includes('L<N>'), 'fenced placeholder was parsed');
  assert.ok(!allReported.includes('L7'), 'fenced example was parsed');
  assert.ok(!allReported.includes('L9'), 'appendix lane was parsed');
});

test('parsePlanLanes role inference handles all four combinations correctly', () => {
  const planText = [
    '# Roles Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Attack this plan',
    '',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    '',
    '### Lane 1: Custom title read-only',
    '',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    'Worktree: none (read-only)',
    'Depends on: none',
    '',
    '### Lane 2: Ordinary writer',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L2',
    'Depends on: none',
    '',
    '### Lane 3: Integration',
    '',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    'Worktree: /Users/anthony/.claude/worktrees/test/L3',
    'Depends on: L0, L1, L2',
    '',
    '### Lane 4: Custom title shared writer',
    '',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    'Worktree: shared, single writer',
    'Depends on: L0, L1, L2, L3',
    'Reviewers: controller=none; independent=Claude/Opus 5 · high',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 5);
  assert.strictEqual(parsed.lanes[0].role, 'critic');
  assert.strictEqual(parsed.lanes[1].role, 'critic');
  assert.strictEqual(parsed.lanes[2].role, 'writer');
  assert.strictEqual(parsed.lanes[3].role, 'integration');
  // Wave 2 round 8 finding M1: Lane 4's shared worktree plus a named
  // independent reviewer used to be enough, on its own, to also
  // classify it as integration - silently dropping it from the board
  // (loadPlanIntoBoard keeps only the last such lane). Lane 3's own
  // title is the plan's real integration marker; Lane 4 carries no
  // integration marker of its own (no matching title, no "completion
  // review" wording in its Hygiene or Reviewers line), so it is
  // demoted back to a writer, with its own independent reviewer
  // (Claude/Opus 5 · high) preserved on lane.reviewer.
  assert.strictEqual(parsed.lanes[4].role, 'writer');
  assert.deepStrictEqual(parsed.lanes[4].reviewer, { modelId: 'opus-5', effort: 'high' });
  assert.ok(
    parsed.warnings.some((w) => w.includes('L4') && w.includes('L3')),
    'expected a parse warning naming L4 as demoted in favor of the designated integration lane L3'
  );
});

test('parsePlanLanes correctly detects hasWorkOrder false for empty stubs and true for real orders', () => {
  const planText = [
    '# Work Order Check',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Empty stub lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: none (read-only)',
    'Depends on: none',
    '',
    'Work order:',
    '',
    '(empty work-order stub, fill in before this lane runs)',
    '',
    '### Lane 1: Real order lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L1',
    'Depends on: none',
    '',
    'Work order:',
    '1. Do the real work.',
    '',
    '### Lane 2: No work order section',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L2',
    'Depends on: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes[0].hasWorkOrder, false);
  assert.strictEqual(parsed.lanes[1].hasWorkOrder, true);
  assert.strictEqual(parsed.lanes[2].hasWorkOrder, false);
});

test('parsePlanLanes handles empty text and missing sections gracefully', () => {
  const emptyParsed = parsePlanLanes('');
  assert.strictEqual(emptyParsed.lanes.length, 0);
  assert.strictEqual(emptyParsed.runner, null);
  assert.ok(emptyParsed.warnings.length > 0);

  const noLanesParsed = parsePlanLanes('# Just Title\n\nNo lanes here.');
  assert.strictEqual(noLanesParsed.lanes.length, 0);
  assert.strictEqual(noLanesParsed.runner, null);
  assert.ok(noLanesParsed.warnings.some((w) => w.includes('No "## Lanes" section found')));
});

test('parsePlanLanes and layoutFromParsedPlan output never contains an em dash or an en dash', () => {
  const text = readFileSync(REAL_PLAN_FIXTURE, 'utf8');
  const parsed = parsePlanLanes(text);
  assertNoEmOrEnDash(JSON.stringify(parsed), 'parsePlanLanes real plan JSON output');

  const layout = layoutFromParsedPlan(parsed, {
    title: 'Lane Planner',
    planId: '2026-09-05-lane-planner',
    targetDocsDir: '/Users/anthony/Projects/docs',
    existingPlanPath: '/Users/anthony/Projects/docs/PLAN-lane-planner.md',
  });
  assertNoEmOrEnDash(JSON.stringify(layout), 'layoutFromParsedPlan JSON output');
});

// ---------------------------------------------------------------------
// Wave 2 completion review findings H-A and M-B (2026-09-06): parsing a
// real, fully written plan, turning it into a Layout JSON object with
// layoutFromParsedPlan, and patching it straight back with
// renderLanesPatch used to rewrite every lane's Worktree, Setup line,
// runtime rows, Reviewers line, and Hygiene line from scratch, even
// though nothing was edited - because layoutFromParsedPlan dropped the
// worktree, reviewTier, runtime, and hygiene text parsePlanLanes had
// already captured. These two real plan fixtures (copied verbatim from
// /Users/anthony/Projects/docs) are the actual plans that surfaced the
// bug: every lane in both carries its own Setup-line fallback, a
// per-runtime routing row for all three runtimes, and a Reviewers line
// with hand written qualifiers, so a naive fix that only patches the
// four named fields without also preserving the model label, the
// runtime rows, and the Reviewers line text would still show a diff
// here.
// ---------------------------------------------------------------------

function lanesSectionOf(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^## Lanes\s*$/.test(line));
  assert.notStrictEqual(start, -1, 'expected a "## Lanes" heading in the fixture');
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function assertRoundTripsLanesSectionByteIdentical(fixturePath) {
  const originalText = readFileSync(fixturePath, 'utf8');
  const parsed = parsePlanLanes(originalText);
  assert.deepStrictEqual(parsed.warnings, [], `expected no parse warnings for ${fixturePath}`);

  const layout = layoutFromParsedPlan(parsed, {
    existingPlanPath: fixturePath,
    targetDocsDir: '/Users/anthony/Projects/docs',
    // Deliberately not the plan's own real planId, and deliberately not
    // matching any lane's actual Worktree path: a round trip with
    // nothing edited must reproduce every Worktree, Setup, runtime row,
    // Reviewers, and Hygiene line from the carried parsed text, never
    // from a freshly computed path keyed to this planId.
    planId: 'not-the-real-plan-id',
  });

  const { text: patchedText, report } = renderLanesPatch(originalText, layout);

  const originalLanesSection = lanesSectionOf(originalText);
  const patchedLanesSection = lanesSectionOf(patchedText);
  assert.strictEqual(
    patchedLanesSection,
    originalLanesSection,
    `expected zero changed lines in the Lanes section of ${fixturePath}`
  );
  assert.deepStrictEqual(report.flaggedMissing, []);
  assert.deepStrictEqual(report.appended, []);
  assert.deepStrictEqual(report.unresolved, []);
  return { parsed, layout, patchedText };
}

test('renderLanesPatch round trip: the real wave 2 plan patches back with zero changed lines in the Lanes section', () => {
  assertRoundTripsLanesSectionByteIdentical(join(FIXTURES_DIR, 'wave2-plan.md'));
});

test('renderLanesPatch round trip: the real lane planner follow-ups plan patches back with zero changed lines in the Lanes section', () => {
  assertRoundTripsLanesSectionByteIdentical(join(FIXTURES_DIR, 'followups-plan.md'));
});

test('finding M-B: a lane\'s Review: tier is carried from the parsed reviewTier, not recomputed from its reviewer, so Lane 2 reads "controller + independent" and Lane 4 reads "controller" exactly as authored', () => {
  const { layout } = (() => {
    const fixturePath = join(FIXTURES_DIR, 'wave2-plan.md');
    const originalText = readFileSync(fixturePath, 'utf8');
    const parsed = parsePlanLanes(originalText);
    const layout = layoutFromParsedPlan(parsed, { existingPlanPath: fixturePath, targetDocsDir: '/Users/anthony/Projects/docs' });
    return { layout };
  })();

  const lane2 = layout.lanes.find((l) => l.id === 'L2');
  const lane4 = layout.lanes.find((l) => l.id === 'L4');
  assert.ok(lane2, 'expected Lane 2 in the parsed wave 2 plan');
  assert.ok(lane4, 'expected Lane 4 in the parsed wave 2 plan');

  // Both lanes carry an agreed independent reviewer (lane.reviewer), the
  // exact shape that, before this fix, made reviewTierFor derive
  // "controller" for every lane regardless of what the file's own
  // Setup line actually said.
  assert.ok(lane2.reviewer && lane2.reviewer.modelId, 'expected Lane 2 to carry an independent reviewer');
  assert.strictEqual(lane2.reviewTier, 'controller + independent');

  const { text: patched } = renderLanesPatch(readFileSync(join(FIXTURES_DIR, 'wave2-plan.md'), 'utf8'), layout);
  assert.match(patched, /### Lane 2:[\s\S]*?\nSetup:[^\n]*Review: controller \+ independent\n/);
  assert.match(patched, /### Lane 4:[\s\S]*?\nSetup:[^\n]*Review: controller\n/);
});

// ---------------------------------------------------------------------
// Completion review round 2 corrections: label aliases (ruling 3),
// unresolved model lanes (ruling 4), role inference (ruling 22), and
// ownedPaths fence scanning (ruling 27).
// ---------------------------------------------------------------------

test('parsePlanLanes resolves label aliases in order (catalog label, effort-suffixed label, bare id, agy-style id), with an effort embedded in the label winning over a conflicting Setup line effort', () => {
  const planText = [
    '# Alias Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Agy style bare id',
    '',
    'Setup: gemini-3.8-flash-high · Lane: Codex · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    '',
    '### Lane 1: Effort suffixed label conflicting with the Setup line effort',
    '',
    'Setup: Gemini 3.8 Flash (High) · low · Lane: Antigravity · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L1',
    'Depends on: none',
    '',
    '### Lane 2: Bare catalog id',
    '',
    'Setup: gemini-3.8-flash · high · Lane: Claude · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L2',
    'Depends on: none',
    '',
    '### Lane 3: Plain catalog label',
    '',
    'Setup: Gemini 3.8 Flash · high · Lane: Claude · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L3',
    'Depends on: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.deepStrictEqual(parsed.warnings, []);
  assert.strictEqual(parsed.lanes.length, 4);
  assert.deepStrictEqual(
    parsed.lanes.map((l) => [l.modelId, l.effort]),
    [
      ['gemini-3.8-flash', 'high'],
      ['gemini-3.8-flash', 'high'],
      ['gemini-3.8-flash', 'high'],
      ['gemini-3.8-flash', 'high'],
    ]
  );
});

function extractLaneBlock(text, headerPrefix, nextHeaderPrefix) {
  const start = text.indexOf(headerPrefix);
  assert.ok(start !== -1, `${headerPrefix} not found`);
  const afterStart = nextHeaderPrefix ? text.indexOf(nextHeaderPrefix, start) : -1;
  return afterStart === -1 ? text.slice(start) : text.slice(start, afterStart);
}

test('an unresolved model lane keeps its place: layoutFromParsedPlan does not drop it, its setup block is preserved byte for byte on patch, and the integration lane\'s Depends on line is never shortened', () => {
  const planText = [
    '# Unresolved Model Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Good writer',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high',
    'Hygiene: none',
    '',
    '### Lane 1: Mystery writer',
    '',
    'Setup: Super-Model-X · high · Lane: Claude · Review: controller',
    '  Claude: Super-Model-X · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/test/L1',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: none',
    '',
    '### Lane 2: Integration',
    '',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    '  Claude: Fable 5.1 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: shared, single writer',
    'Depends on: L0, L1',
    'Agents: none',
    'Reviewers: controller=Claude/Opus 5 · high completion review of the cumulative diff; independent=none',
    'Hygiene: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 3);
  const mystery = parsed.lanes[1];
  assert.strictEqual(mystery.id, 'L1');
  assert.strictEqual(mystery.modelId, null);
  assert.strictEqual(mystery.unresolved, true);
  assert.ok(parsed.warnings.some((w) => w.includes('Super-Model-X')));

  const layout = layoutFromParsedPlan(parsed, {
    title: 'Unresolved Model Test',
    planId: 'unresolved-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
  });
  // layoutFromParsedPlan keeps the unresolved lane rather than dropping it.
  assert.deepStrictEqual(layout.lanes.map((l) => l.id), ['L0', 'L1', 'L2']);
  const layoutMystery = layout.lanes.find((l) => l.id === 'L1');
  assert.strictEqual(layoutMystery.unresolved, true);
  assert.strictEqual(layoutMystery.modelId, null);

  const { text, report } = renderLanesPatch(planText, layout);

  // The unresolved lane is reported distinctly from "updated", and its
  // setup block is byte for byte identical to the original.
  assert.deepStrictEqual(report.unresolved, ['L1']);
  assert.ok(!report.updated.includes('L1'));
  const originalBlock = extractLaneBlock(planText, '### Lane 1: Mystery writer', '### Lane 2: Integration');
  const patchedBlock = extractLaneBlock(text, '### Lane 1: Mystery writer', '### Lane 2: Integration');
  assert.strictEqual(patchedBlock, originalBlock);

  // The integration lane's Depends on line still names both other
  // lanes, including the unresolved one: it is never shortened.
  const integrationBlock = extractLaneBlock(text, '### Lane 2: Integration', null);
  assert.ok(integrationBlock.includes('Depends on: L0, L1'), 'Depends on line was shortened');
});

test('parsePlanLanes infers researcher role only from an explicit signal: a research title, or a Reviewers line that mentions research; a plain writer lane with Review: none and no reviewer is still a writer', () => {
  const planText = [
    '# Researcher Role Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Research pool data',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    '',
    '### Lane 1: A writer whose Reviewers line mentions research',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L1',
    'Depends on: none',
    'Reviewers: controller=none; independent=none, this is a research spike',
    '',
    '### Lane 2: Writer with Review none and no reviewer at all',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: none',
    'Worktree: /Users/anthony/.claude/worktrees/test/L2',
    'Depends on: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 3);
  assert.strictEqual(parsed.lanes[0].role, 'researcher');
  assert.strictEqual(parsed.lanes[1].role, 'researcher');
  // No explicit research signal (title or Reviewers line) here, even
  // though the Setup line reads Review: none and there is no
  // reviewer: this is still a writer, not a researcher.
  assert.strictEqual(parsed.lanes[2].role, 'writer');
});

test('a writer lane with no reviewer and owned paths round-trips through renderNewPlan, parsePlanLanes, and layoutFromParsedPlan with role writer and ownedPaths intact', () => {
  const layout = {
    schemaVersion: 1,
    title: 'Writer No Reviewer Round Trip',
    planId: 'writer-no-reviewer-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    lanes: [
      {
        id: 'L0',
        role: 'writer',
        title: 'Quiet writer with no reviewer',
        modelId: 'sonnet-5',
        effort: 'high',
        fallback: null,
        ownedPaths: ['/Users/anthony/Projects/docs/file-a.js', '/Users/anthony/Projects/docs/file-b.js'],
        dependsOn: [],
      },
      {
        id: 'L1',
        role: 'integration',
        title: 'Integration',
        modelId: 'fable-5-1',
        effort: 'high',
        fallback: null,
        completionReviewer: { modelId: 'opus-5', effort: 'high' },
        hygiene: 'gemini-3.8-flash-low',
        dependsOn: ['L0'],
      },
    ],
    overrides: [],
  };

  const planText = renderNewPlan(layout);
  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 2);
  assert.strictEqual(parsed.lanes[0].role, 'writer');
  assert.strictEqual(parsed.lanes[0].reviewer, null);
  assert.deepStrictEqual(parsed.lanes[0].ownedPaths, [
    '/Users/anthony/Projects/docs/file-a.js',
    '/Users/anthony/Projects/docs/file-b.js',
  ]);

  const reconstructed = layoutFromParsedPlan(parsed, {
    title: 'Writer No Reviewer Round Trip',
    planId: 'writer-no-reviewer-test',
    targetDocsDir: '/Users/anthony/Projects/docs',
  });
  assert.strictEqual(reconstructed.lanes[0].role, 'writer');
  assert.deepStrictEqual(reconstructed.lanes[0].ownedPaths, [
    '/Users/anthony/Projects/docs/file-a.js',
    '/Users/anthony/Projects/docs/file-b.js',
  ]);
});

// ---------------------------------------------------------------------
// Finding D (wave 2 L1, 2026-09-06 completion review): independentLineFor
// only looked at completionReviewer, so a plan's own agreed independent
// reviewer (captured into lane.reviewer by parsePlanLanes from the
// Reviewers line's own independent= field) was silently rewritten to
// "independent=none" on every re-patch, even though nothing was edited.
// ---------------------------------------------------------------------

test('parsePlanLanes then layoutFromParsedPlan then renderLanesPatch keeps a writer lane\'s Reviewers line byte identical when nothing was edited (finding D)', () => {
  const existingText = [
    '# A Plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer lane',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /Users/anthony/.claude/worktrees/a-plan/L0',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
    'Work order:',
    '1. Do the work.',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(existingText);
  assert.deepStrictEqual(parsed.lanes[0].reviewer, { modelId: 'opus-5', effort: 'high' });

  const layout = layoutFromParsedPlan(parsed, {
    title: 'A Plan',
    planId: 'a-plan',
    targetDocsDir: '/Users/anthony/Projects/docs',
    existingPlanPath: null,
  });

  const { text } = renderLanesPatch(existingText, layout);

  const withoutTeamsSection = (value) => {
    const lines = value.split('\n');
    const start = lines.findIndex((line) => line === '## Teams');
    if (start === -1) return value;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^## /.test(lines[i])) {
        end = i;
        break;
      }
    }
    return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
  };

  // Before the fix this line was rewritten to "independent=none",
  // dropping the plan's agreed independent reviewer even though
  // nothing was actually edited.
  assert.ok(
    text.includes(
      'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high'
    )
  );
  assert.strictEqual(withoutTeamsSection(text), withoutTeamsSection(existingText));
  assert.strictEqual(
    text.match(/^Reviewers:.*$/m)?.[0],
    existingText.match(/^Reviewers:.*$/m)?.[0]
  );
});

test('parsePlanLanes derives a writer\'s reviewer from DEFAULTS when the controller line names no model and the Review: field says controller', () => {
  const planText = [
    '# Derived Reviewer Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Ordinary writer with no Reviewers line at all',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 1);
  assert.strictEqual(parsed.lanes[0].role, 'writer');
  assert.deepStrictEqual(parsed.lanes[0].reviewer, { ...DEFAULTS.reviewer });
});

test('parsePlanLanes ownedPaths excludes comment lines and blank lines inside the allowlist fence', () => {
  const planText = [
    '# Owned Paths Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Writer with a commented allowlist',
    '',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L0',
    'Depends on: none',
    '',
    '```allowlist',
    '# Lane 0 owns these paths.',
    '',
    '/Users/anthony/Projects/docs/file-a.js',
    '# a comment about file-b',
    '',
    '/Users/anthony/Projects/docs/file-b.js',
    '```',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 1);
  assert.deepStrictEqual(parsed.lanes[0].ownedPaths, [
    '/Users/anthony/Projects/docs/file-a.js',
    '/Users/anthony/Projects/docs/file-b.js',
  ]);
});

// Wave 2 round 8 finding H1: the controller half of an integration
// lane's Reviewers line can carry the "completion review" wording
// (controllerCarriesCompletionReview) while still naming nobody
// extractReviewerModel can resolve to a catalog model. Each text below
// is a real example from the completion review finding.
const UNRESOLVABLE_CONTROLLER_TEXTS = [
  'Anthony reads the completion review himself',
  'a fresh Claude/Opus 5 · high chat does the completion review',
  'Claude / Opus 5 · high completion review, same person as controller',
];

function integrationPlanTextWithControllerText(ctrlText) {
  return [
    '# H1 Unresolved Controller Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 6: Integration',
    '',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    'Worktree: shared, single writer (dashboard main)',
    'Depends on: none',
    `Reviewers: controller=${ctrlText}; independent=Codex/gpt-5.6-terra · high read-only if codex primary is below 100 percent`,
    'Hygiene: Haiku 4.5 · low sweep before the completion review',
    '',
  ].join('\n');
}

for (const ctrlText of UNRESOLVABLE_CONTROLLER_TEXTS) {
  test(`round 8 finding H1: an integration lane's unresolvable controller text "${ctrlText}" produces a parse warning, keeps completionReviewer null, and marks the lane not editable`, () => {
    const planText = integrationPlanTextWithControllerText(ctrlText);
    const parsed = parsePlanLanes(planText);
    const lane = parsed.lanes.find((l) => l.id === 'L6');
    assert.ok(lane, 'expected to find Lane 6');
    assert.strictEqual(lane.role, 'integration');
    assert.strictEqual(lane.completionReviewer, null, 'expected no default or partial reviewer written');
    assert.strictEqual(lane.completionReviewerUnresolved, true);
    assert.strictEqual(lane.completionReviewerRawText, ctrlText);
    assert.ok(
      parsed.warnings.some((w) => w.includes('L6') && w.toLowerCase().includes('completion review')),
      `expected a parse warning naming L6: ${JSON.stringify(parsed.warnings)}`
    );
  });
}

test('round 8 finding H1: a writer lane whose controller half both carries the "completion review" wording and resolves a model still gets its reviewer from the independent half, not the controller half', () => {
  // The Lane 1 rewrite from the finding: the controller half resolves
  // fine (Sonnet 5), but this is an ordinary writer lane, not the
  // integration lane, so its real reviewer is the independent half.
  const planText = [
    '# H1 Writer Controller Test',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 1: Plan parser',
    '',
    'Setup: Gemini 3.8 Flash (High) · high · Lane: Antigravity · Review: controller',
    'Worktree: /Users/anthony/.claude/worktrees/test/L1',
    'Depends on: none',
    'Reviewers: controller=Claude/Sonnet 5 · high completion review notes filed separately; independent=Claude/Opus 5 · high at Lane 6',
    'Hygiene: Haiku 4.5 · low sweep before review',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  const lane = parsed.lanes.find((l) => l.id === 'L1');
  assert.ok(lane, 'expected to find Lane 1');
  assert.strictEqual(lane.role, 'writer');
  assert.deepStrictEqual(lane.reviewer, { modelId: 'opus-5', effort: 'high' });
  assert.strictEqual(lane.completionReviewer, null, 'a writer lane carries no completion reviewer concept');
});

test('round 8 finding M1: Lane 4\'s Reviewers line changed to the ordinary independent-reviewer form no longer misclassifies it as integration, demotes it to a writer with a parse warning, and the modified fixture still round trips with zero changed lines', () => {
  const fixturePath = join(FIXTURES_DIR, 'wave2-plan.md');
  const originalText = readFileSync(fixturePath, 'utf8');
  const originalReviewersLine =
    'Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=none';
  const modifiedReviewersLine =
    'Reviewers: controller=Claude/Sonnet 5 · high read-only on landing; independent=Claude/Opus 5 · high at Lane 6';
  assert.ok(
    originalText.includes(originalReviewersLine),
    'expected to find Lane 4\'s original Reviewers line in the wave 2 fixture'
  );
  const modifiedText = originalText.replace(originalReviewersLine, modifiedReviewersLine);

  const parsed = parsePlanLanes(modifiedText);
  const lane4 = parsed.lanes.find((l) => l.id === 'L4');
  const lane6 = parsed.lanes.find((l) => l.id === 'L6');
  assert.ok(lane4 && lane6, 'expected both Lane 4 and Lane 6 in the modified fixture');
  assert.strictEqual(lane4.role, 'writer', 'expected Lane 4 to stay a writer, not become a second integration lane');
  assert.strictEqual(lane6.role, 'integration', 'expected Lane 6 to remain the sole integration lane');
  assert.deepStrictEqual(lane4.reviewer, { modelId: 'opus-5', effort: 'high' });
  assert.ok(
    parsed.warnings.some((w) => w.includes('L4') && w.includes('L6')),
    `expected a parse warning naming L4 as demoted in favor of the designated integration lane L6: ${JSON.stringify(parsed.warnings)}`
  );

  const layout = layoutFromParsedPlan(parsed, {
    existingPlanPath: fixturePath,
    targetDocsDir: '/Users/anthony/Projects/docs',
    planId: 'not-the-real-plan-id',
  });
  const { text: patchedText, report } = renderLanesPatch(modifiedText, layout);
  assert.strictEqual(
    lanesSectionOf(patchedText),
    lanesSectionOf(modifiedText),
    'expected zero changed lines in the Lanes section of the modified fixture when nothing on the board was edited'
  );
  assert.deepStrictEqual(report.flaggedMissing, []);
  assert.deepStrictEqual(report.appended, []);
  assert.deepStrictEqual(report.unresolved, []);
});

test('round trip test: renderNewPlan then parsePlanTeams returns the same teams', () => {
  const layout = {
    schemaVersion: 2,
    title: 'Round Trip Plan',
    planId: 'round-trip-teams',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'new',
    existingPlanPath: null,
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        mandate: 'attack the plan and gather evidence before code moves',
        members: ['L0'],
        review: null,
        loop: { maxRounds: 1, judge: null, stopOn: null },
        handsTo: ['build'],
        dependsOn: [],
      },
      {
        id: 'build',
        name: 'Build',
        mandate: 'implement features and tests',
        members: ['L1', 'L2'],
        review: { modelId: 'sonnet-5', effort: 'high' },
        loop: {
          maxRounds: 3,
          judge: { modelId: 'opus-5', effort: 'high' },
          stopOn: 'the landing review returns PASS',
        },
        handsTo: ['integration'],
        dependsOn: ['recon'],
      },
      {
        id: 'integration',
        name: 'Integration',
        mandate: 'integrate and verify',
        members: ['L3'],
        review: null,
        loop: { maxRounds: 3, judge: null, stopOn: null },
        handsTo: [],
        dependsOn: ['build'],
      },
    ],
    lanes: [
      { id: 'L0', role: 'critic', title: 'Attack', modelId: 'opus-5', effort: 'high', teamId: 'recon', dependsOn: [] },
      { id: 'L1', role: 'writer', title: 'Core', modelId: 'gemini-3.8-flash', effort: 'high', teamId: 'build', dependsOn: [] },
      { id: 'L2', role: 'writer', title: 'UI', modelId: 'sonnet-5', effort: 'high', teamId: 'build', dependsOn: [] },
      { id: 'L3', role: 'integration', title: 'Integration', modelId: 'fable-5-1', effort: 'high', teamId: 'integration', dependsOn: ['L0', 'L1', 'L2'] },
    ],
    overrides: [],
  };

  const planText = renderNewPlan(layout);
  const { teams: parsedTeams, warnings } = parsePlanTeams(planText);

  assert.strictEqual(warnings.length, 0);
  assert.deepStrictEqual(parsedTeams, layout.teams);
  assertNoEmOrEnDash(planText, 'renderNewPlan round trip output');
});

test('migrateLayout migrates a real v1 saved layout to v2, asserting no lane is lost and every lane has exactly one teamId', () => {
  const v1Layout = JSON.parse(readFileSync(join(FIXTURES_DIR, 'sample-layout.json'), 'utf8'));
  const originalLanesCount = v1Layout.lanes.length;

  const migrated = migrateLayout(v1Layout);

  assert.strictEqual(migrated.schemaVersion, 2);
  assert.strictEqual(v1Layout.schemaVersion, 1);
  assert.strictEqual(v1Layout.teams, undefined);

  assert.strictEqual(migrated.teams.length, 1);
  const allLanesTeam = migrated.teams.find((t) => t.id === 'all-lanes');
  assert.ok(allLanesTeam, 'expected all-lanes team');
  assert.strictEqual(allLanesTeam.name, 'All lanes');

  assert.strictEqual(migrated.lanes.length, originalLanesCount);

  for (const lane of migrated.lanes) {
    assert.ok(lane.teamId, `lane ${lane.id} is missing teamId`);
    assert.strictEqual(lane.teamId, 'all-lanes');
    assert.ok(allLanesTeam.members.includes(lane.id));
  }

  assert.strictEqual(migrated.title, v1Layout.title);
  assert.strictEqual(migrated.planId, v1Layout.planId);
  assert.strictEqual(migrated.targetDocsDir, v1Layout.targetDocsDir);
  assert.strictEqual(migrated.runner, v1Layout.runner);
  assert.deepStrictEqual(migrated.coordinator, v1Layout.coordinator);
  assert.deepStrictEqual(migrated.overrides, v1Layout.overrides);

  const l1Orig = v1Layout.lanes.find((l) => l.id === 'L1');
  const l1Migrated = migrated.lanes.find((l) => l.id === 'L1');
  assert.deepStrictEqual(l1Migrated.ownedPaths, l1Orig.ownedPaths);
  assert.deepStrictEqual(l1Migrated.reviewer, l1Orig.reviewer);
  assert.strictEqual(l1Migrated.title, l1Orig.title);
  assertNoEmOrEnDash(JSON.stringify(migrated), 'migrated v1 layout');
});

test('migrateLayout creates both default teams for the integration fixture', () => {
  const planText = readFileSync(REAL_PLAN_FIXTURE, 'utf8');
  const parsed = parsePlanLanes(planText);
  const layout = layoutFromParsedPlan(parsed, {
    planId: 'fixture-integration',
    targetDocsDir: '/Users/anthony/Projects/docs',
  });
  const migrated = migrateLayout(layout);
  assert.deepStrictEqual(migrated.teams.map((team) => team.id), ['all-lanes', 'integration']);
  assert.ok(migrated.teams.find((team) => team.id === 'integration').members.includes('L5'));
});

test('migrateLayout creates landing teams lazily for v2 layouts while preserving v1 defaults', () => {
  const customOwner = migrateLayout({
    schemaVersion: 2,
    teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
    lanes: [{ id: 'L0', role: 'writer', modelId: 'sonnet-5' }],
  });
  assert.deepStrictEqual(customOwner.teams.map((team) => team.id), ['build']);
  assert.strictEqual(customOwner.lanes[0].teamId, 'build');
  assert.doesNotMatch(renderTeamsSection(customOwner), /### Team: All lanes/);
  assert.ok(!checkLayout(customOwner, {}).some((warning) => warning.code === 'team-empty'));

  const v1 = migrateLayout({
    schemaVersion: 1,
    lanes: [
      { id: 'L0', role: 'writer', modelId: 'sonnet-5' },
      { id: 'L1', role: 'integration', modelId: 'fable-5-1' },
    ],
  });
  assert.deepStrictEqual(v1.teams.map((team) => team.id), ['all-lanes', 'integration']);

  const orphan = migrateLayout({
    schemaVersion: 2,
    teams: [{ id: 'build', name: 'Build', members: ['L0'] }],
    lanes: [
      { id: 'L0', role: 'writer', modelId: 'sonnet-5' },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
  });
  assert.deepStrictEqual(orphan.teams.map((team) => team.id), ['build', 'all-lanes']);
  assert.deepStrictEqual(orphan.teams.find((team) => team.id === 'build').members, ['L0']);
  assert.deepStrictEqual(orphan.teams.find((team) => team.id === 'all-lanes').members, ['L1']);
});

test('migrateLayout migrates a layout parsed from the real Lane Planner plan copy, asserting no lane is lost and every lane has exactly one teamId', () => {
  const planText = readFileSync(REAL_PLAN_FIXTURE, 'utf8');
  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 6);

  const layout = layoutFromParsedPlan(parsed, {
    planId: '2026-09-05-lane-planner',
    targetDocsDir: '/Users/anthony/Projects/docs',
  });

  const migrated = migrateLayout(layout);

  assert.strictEqual(migrated.schemaVersion, 2);
  assert.strictEqual(migrated.lanes.length, 6);

  const allLanesTeam = migrated.teams.find((t) => t.id === 'all-lanes');
  const integrationTeam = migrated.teams.find((t) => t.id === 'integration');
  assert.ok(allLanesTeam && integrationTeam);

  assert.deepStrictEqual(allLanesTeam.members, ['L0', 'L1', 'L2', 'L3', 'L4']);
  assert.deepStrictEqual(integrationTeam.members, ['L5']);

  for (const lane of migrated.lanes) {
    assert.ok(lane.teamId, `lane ${lane.id} missing teamId`);
    if (lane.id === 'L5') {
      assert.strictEqual(lane.teamId, 'integration');
    } else {
      assert.strictEqual(lane.teamId, 'all-lanes');
    }
  }
  assertNoEmOrEnDash(JSON.stringify(migrated), 'migrated real plan layout');
});

test('patchPlanLanes on a real plan file proves every non-Teams byte is unchanged and reports teamsRewritten true', () => {
  const originalPlanText = readFileSync(REAL_PLAN_FIXTURE, 'utf8');
  const parsed = parsePlanLanes(originalPlanText);
  const layout = migrateLayout(
    layoutFromParsedPlan(parsed, {
      planId: '2026-09-05-lane-planner',
      targetDocsDir: '/Users/anthony/Projects/docs',
      existingPlanPath: REAL_PLAN_FIXTURE,
    })
  );

  const { text: patchedText, report } = patchPlanLanes(originalPlanText, layout);

  assert.strictEqual(report.teamsRewritten, true);
  assert.strictEqual(report.appended.length, 0);
  assert.strictEqual(report.flaggedMissing.length, 0);

  assert.ok(patchedText.includes('## Teams\n'));
  assert.ok(patchedText.includes('### Team: All lanes (all-lanes)'));
  assert.ok(patchedText.includes('### Team: Integration (integration)'));

  const originalLanesIdx = originalPlanText.indexOf('## Lanes\n');
  const patchedLanesIdx = patchedText.indexOf('## Lanes\n');
  assert.ok(originalLanesIdx !== -1 && patchedLanesIdx !== -1);

  const originalLanesOnward = originalPlanText.slice(originalLanesIdx);
  const patchedLanesOnward = patchedText.slice(patchedLanesIdx);
  assert.strictEqual(
    patchedLanesOnward,
    originalLanesOnward,
    'expected all bytes from ## Lanes onward to be byte identical'
  );

  const patchedTeamsIdx = patchedText.indexOf('## Teams\n');
  const originalBeforeLanes = originalPlanText.slice(0, originalLanesIdx);
  const patchedBeforeTeams = patchedText.slice(0, patchedTeamsIdx);
  assert.strictEqual(
    patchedBeforeTeams,
    originalBeforeLanes,
    'expected all bytes before Teams section to be byte identical'
  );

  assertNoEmOrEnDash(patchedText, 'patched real plan text');
});

test('parsePlanLanes assigns teamId from Teams section membership when present', () => {
  const planText = [
    '# Team Plan',
    '',
    '## Teams',
    '',
    '### Team: Recon (recon)',
    'Members: L0',
    '',
    '### Team: Core (core)',
    'Members: L1',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Attacker',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    '  Claude: Opus 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: none (read-only)',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none (read-only critic lane)',
    '',
    '### Lane 1: Writer',
    'Setup: Sonnet 5 · high · Lane: Claude · Review: controller',
    '  Claude: Sonnet 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: /path/L1',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=none',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 2);
  assert.strictEqual(parsed.lanes[0].teamId, 'recon');
  assert.strictEqual(parsed.lanes[1].teamId, 'core');
});

test('parsePlanLanes assigns migration default teamId when no Teams section exists', () => {
  const planText = [
    '# No Teams Plan',
    '',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
    '### Lane 0: Attacker',
    'Setup: Opus 5 · high · Lane: Claude · Review: none',
    '  Claude: Opus 5 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: none (read-only)',
    'Depends on: none',
    'Agents: none',
    'Reviewers: controller=none; independent=none',
    'Hygiene: none (read-only critic lane)',
    '',
    '### Lane 1: Integration',
    'Setup: Fable 5.1 · high · Lane: Claude · Review: controller + independent',
    '  Claude: Fable 5.1 · high',
    '  Codex: (not used for this lane)',
    '  Antigravity: (not used for this lane)',
    'Worktree: shared, single writer',
    'Depends on: L0',
    'Agents: none',
    'Reviewers: controller=Claude/Fable 5.1 reads the diff on landing; independent=Claude/Opus 5 · high',
    'Hygiene: Gemini 3.8 Flash (Low) sweep before review (fallback Haiku 4.5 · low)',
    '',
  ].join('\n');

  const parsed = parsePlanLanes(planText);
  assert.strictEqual(parsed.lanes.length, 2);
  assert.strictEqual(parsed.lanes[0].teamId, 'all-lanes');
  assert.strictEqual(parsed.lanes[1].teamId, 'integration');
});

test('migrateLayout uses lane teamId as truth, resolves one listed owner, prunes stale members, and does not mutate frozen input', () => {
  const input = {
    schemaVersion: 2,
    teams: [
      { id: 'alpha', name: 'Alpha', members: ['L1', 'L99'], review: null, loop: {}, handsTo: [], dependsOn: [] },
      { id: 'beta', name: 'Beta', members: ['L1'], review: null, loop: {}, handsTo: [], dependsOn: [] },
      { id: 'integration', name: 'Integration', members: [], review: null, loop: {}, handsTo: [], dependsOn: [] },
    ],
    lanes: [
      { id: 'L0', role: 'writer', modelId: 'sonnet-5', teamId: 'missing-team' },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
      { id: 'L2', role: 'integration', modelId: 'fable-5-1', teamId: 'missing-team' },
    ],
  };
  const before = JSON.stringify(input);
  const freezeDeep = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freezeDeep(child);
    }
    return value;
  };
  const migrated = migrateLayout(freezeDeep(input));

  assert.strictEqual(migrated.lanes[0].teamId, 'all-lanes');
  assert.strictEqual(migrated.lanes[1].teamId, 'all-lanes');
  assert.strictEqual(migrated.lanes[2].teamId, 'integration');
  assert.deepStrictEqual(migrated.teams.find((team) => team.id === 'all-lanes').members, ['L0', 'L1']);
  assert.deepStrictEqual(migrated.teams.find((team) => team.id === 'alpha').members, []);
  assert.deepStrictEqual(migrated.teams.find((team) => team.id === 'beta').members, []);
  assert.deepStrictEqual(migrated.teams.find((team) => team.id === 'integration').members, ['L2']);
  assert.strictEqual(JSON.stringify(input), before);
});

test('migrateLayout creates only the default teams required by the lanes, including for null input', () => {
  const withoutIntegration = migrateLayout({ schemaVersion: 1, lanes: [{ id: 'L0', role: 'writer' }] });
  assert.deepStrictEqual(withoutIntegration.teams.map((team) => team.id), ['all-lanes']);
  const withIntegration = migrateLayout({
    schemaVersion: 1,
    lanes: [{ id: 'L0', role: 'writer' }, { id: 'L1', role: 'integration' }],
  });
  assert.deepStrictEqual(withIntegration.teams.map((team) => team.id), ['all-lanes', 'integration']);
  const integrationOnly = migrateLayout({
    schemaVersion: 1,
    lanes: [{ id: 'L1', role: 'integration' }],
  });
  assert.deepStrictEqual(integrationOnly.teams.map((team) => team.id), ['integration']);
  assert.deepStrictEqual(migrateLayout(null).teams.map((team) => team.id), ['all-lanes']);
});

test('migrateLayout is idempotent for a v2 layout with two non-default teams and does not mutate input', () => {
  const input = {
    schemaVersion: 2,
    title: 'Idempotent teams',
    planId: 'idempotent-teams',
    targetDocsDir: '/Users/anthony/Projects/docs',
    mode: 'update',
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    teams: [
      {
        id: 'build',
        name: 'Build',
        mandate: 'ship the build',
        members: ['L0'],
        review: { modelId: 'sonnet-5', effort: 'high' },
        loop: {
          maxRounds: 2,
          judge: { modelId: 'opus-5', effort: 'high' },
          stopOn: 'tests pass',
        },
        handsTo: ['verify'],
        dependsOn: [],
      },
      {
        id: 'verify',
        name: 'Verify',
        mandate: 'verify the result',
        members: ['L1'],
        review: { modelId: 'opus-5', effort: 'high' },
        loop: {
          maxRounds: 1,
          judge: { modelId: 'sonnet-5', effort: 'high' },
          stopOn: 'review passes',
        },
        handsTo: [],
        dependsOn: ['build'],
      },
    ],
    lanes: [
      { id: 'L0', role: 'writer', modelId: 'sonnet-5', teamId: 'build' },
      { id: 'L1', role: 'critic', modelId: 'opus-5', teamId: 'verify' },
    ],
  };
  const before = JSON.parse(JSON.stringify(input));
  const once = migrateLayout(input);
  const twice = migrateLayout(once);
  assert.deepStrictEqual(twice, once);
  assert.deepStrictEqual(input, before);
});

test('layoutFromParsedPlan returns v2 teams, preserves team policy fields, and assigns every lane once', () => {
  const parsed = {
    title: 'Parsed Teams',
    runner: 'coordinator',
    teams: [
      {
        id: 'build',
        name: 'Build',
        mandate: 'ship the work',
        members: ['L0'],
        review: { modelId: 'sonnet-5', effort: 'high' },
        loop: { maxRounds: 2, judge: { modelId: 'opus-5', effort: 'high' }, stopOn: 'tests pass' },
        handsTo: ['integration'],
        dependsOn: ['recon'],
      },
    ],
    lanes: [
      { id: 'L0', role: 'writer', title: 'Build', modelId: 'sonnet-5' },
      { id: 'L1', role: 'writer', title: 'Other', modelId: 'sonnet-5' },
    ],
  };
  const result = layoutFromParsedPlan(parsed);
  assert.strictEqual(result.schemaVersion, 2);
  assert.deepStrictEqual(result.teams.find((team) => team.id === 'build'), parsed.teams[0]);
  assert.deepStrictEqual(result.lanes.map((lane) => lane.teamId), ['build', 'all-lanes']);
  assert.deepStrictEqual(result.teams.find((team) => team.id === 'build').members, ['L0']);
});

test('renderTeamsSection emits the fixed policy line, sanitizes dash characters, and filters unusable members', () => {
  const layout = {
    title: 'Team Render',
    planId: 'team-render',
    targetDocsDir: '/Users/anthony/Projects/docs',
    runner: 'coordinator',
    teams: [{
      id: 'build',
      name: `Build ${EM_DASH} Team`,
      mandate: `ship ${EM_DASH} now ${EN_DASH} safely`,
      members: ['L0', 'L1'],
      review: null,
      loop: { maxRounds: 1, judge: null, stopOn: `stop ${EM_DASH} now ${EN_DASH} later` },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [
      { id: 'L0', role: 'writer', modelId: 'sonnet-5', title: 'Writer' },
      { id: 'L1', role: 'writer', modelId: '', title: 'Empty' },
    ],
  };
  const text = renderNewPlan(layout);
  assert.match(text, /Loop policy and team edges are recorded here for a later wave\./);
  assert.match(text, /Members: L0/);
  assert.doesNotMatch(text, new RegExp(EM_DASH));
  assert.doesNotMatch(text, new RegExp(EN_DASH));
});

test('renderLanesPatch reports dropped team members and tracks identical versus changed Teams sections', () => {
  const team = {
    id: 'build',
    name: 'Build',
    mandate: '',
    members: [],
    review: null,
    loop: { maxRounds: 3, judge: null, stopOn: null },
    handsTo: [],
    dependsOn: [],
  };
  const baseLayout = { title: 'Teams', runner: 'coordinator', lanes: [], teams: [team] };
  const section = renderTeamsSection(baseLayout).trimEnd();
  const existing = `# Teams\n\n${section}\n\n## Lanes\n\nRunner: coordinator\n`;
  const identical = renderLanesPatch(existing, baseLayout);
  assert.strictEqual(identical.report.teamsRewritten, false);
  assert.strictEqual(identical.report.teamsProseDropped, false);
  assert.deepStrictEqual(identical.report.teamMembersDropped, []);
  assert.strictEqual(identical.text, existing);

  const changedLayout = { ...baseLayout, teams: [{ ...team, mandate: 'changed' }] };
  const changed = renderLanesPatch(existing, changedLayout);
  assert.strictEqual(changed.report.teamsRewritten, true);
  assert.match(changed.text, /Mandate: changed/);

  const droppedLayout = {
    ...baseLayout,
    lanes: [{ id: 'L0', role: 'writer', modelId: 'sonnet-5', title: 'Writer' }],
    teams: [{ ...team, members: ['L0', 'L1'] }],
  };
  const dropped = renderLanesPatch(existing, droppedLayout);
  assert.deepStrictEqual(dropped.report.teamMembersDropped, ['L1']);
  assert.match(dropped.text, /Members: L0/);
  assert.doesNotMatch(dropped.text, /Members: L0, L1/);

  const withProse = existing.replace('### Team: Build (build)', 'A hand-written sentence that must be dropped.\n\n### Team: Build (build)');
  const proseResult = renderLanesPatch(withProse, baseLayout);
  assert.strictEqual(proseResult.report.teamsProseDropped, true);
  assert.ok(!proseResult.text.includes('A hand-written sentence that must be dropped.'));
});

test('renderNewPlan and parsePlanTeams round trip the fixed Teams policy line without parsing it as a team', () => {
  const layout = {
    title: 'Policy Round Trip',
    planId: 'policy-round-trip',
    targetDocsDir: '/Users/anthony/Projects/docs',
    runner: 'coordinator',
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: '',
      members: [],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [],
  };
  const text = renderNewPlan(layout);
  assert.ok(text.includes('Loop policy and team edges are recorded here for a later wave. Nothing in this plan dispatches or re-dispatches a team; lane Depends on lines are what a runner obeys.\n\n'));
  assert.deepStrictEqual(parsePlanTeams(text).teams, layout.teams);
});

test('renderLanesPatch preserves the Lanes section and all other bytes for Teams fixtures in three positions', () => {
  const fixtureNames = ['teams-above-lanes.md', 'teams-below-lanes.md', 'teams-last-section.md'];
  const removeSection = (text, heading) => {
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line === `## ${heading}`);
    if (start === -1) return text;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^## /.test(lines[i])) {
        end = i;
        break;
      }
    }
    return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
  };
  for (const fixtureName of fixtureNames) {
    const original = readFileSync(join(FIXTURES_DIR, fixtureName), 'utf8');
    const parsedLanes = parsePlanLanes(original);
    const parsedTeams = parsePlanTeams(original).teams;
    const layout = layoutFromParsedPlan({ ...parsedLanes, teams: parsedTeams }, { planId: 'fixture', targetDocsDir: '/Users/anthony/Projects/docs' });
    const patched = renderLanesPatch(original, layout);
    assert.strictEqual((patched.text.match(/^## Teams$/gm) || []).length, 1, fixtureName);
    assert.strictEqual(lanesSectionOf(patched.text), lanesSectionOf(original), fixtureName);
    assert.strictEqual(removeSection(patched.text, 'Teams'), removeSection(original, 'Teams'), fixtureName);
  }
});

test('renderLanesPatch inserts a new Decisions log after Teams when Teams follows Lanes', () => {
  const fixturePath = join(FIXTURES_DIR, 'teams-below-lanes.md');
  const original = readFileSync(fixturePath, 'utf8');
  const parsedLanes = parsePlanLanes(original);
  const parsedTeams = parsePlanTeams(original).teams;
  const layout = {
    ...layoutFromParsedPlan(
      { ...parsedLanes, teams: parsedTeams },
      { planId: 'fixture', targetDocsDir: '/Users/anthony/Projects/docs' }
    ),
    overrides: [{ slotId: 'L0', code: 'pool-full', message: 'kept for the fixture.', keptAt: '2026-09-07T00:00Z' }],
  };

  let result;
  assert.doesNotThrow(() => {
    result = renderLanesPatch(original, layout);
  });
  const patched = result.text;
  assert.strictEqual((patched.match(/^## Teams$/gm) || []).length, 1);
  assert.strictEqual((patched.match(/^## Decisions log$/gm) || []).length, 1);
  assert.ok(patched.indexOf('## Decisions log') > patched.indexOf('## Teams'));
  assert.strictEqual(lanesSectionOf(patched), lanesSectionOf(original));

  const removeRegions = (text) => {
    const lines = text.split('\n');
    const kept = [];
    for (let i = 0; i < lines.length;) {
      if (/^## (Lanes|Teams|Decisions log)$/.test(lines[i])) {
        i++;
        while (i < lines.length && !/^## /.test(lines[i])) i++;
      } else {
        kept.push(lines[i]);
        i++;
      }
    }
    return kept.join('\n');
  };
  assert.strictEqual(removeRegions(patched), removeRegions(original));
});

test('renderLanesPatch appends lanes before a following Teams replacement for adjacent section shapes', () => {
  const fixturePath = join(FIXTURES_DIR, 'teams-below-lanes.md');
  const original = readFileSync(fixturePath, 'utf8');
  const parsedLanes = parsePlanLanes(original);
  const parsedTeams = parsePlanTeams(original).teams;
  const baseLayout = layoutFromParsedPlan(
    { ...parsedLanes, teams: parsedTeams },
    { planId: 'fixture', targetDocsDir: '/Users/anthony/Projects/docs' }
  );
  const appendedLane = {
    id: 'L1',
    role: 'writer',
    title: 'Appended writer',
    modelId: 'sonnet-5',
    effort: 'high',
    teamId: baseLayout.teams[0].id,
    dependsOn: [],
  };
  const layout = {
    ...baseLayout,
    lanes: [...baseLayout.lanes, appendedLane],
    teams: baseLayout.teams.map((team, index) => (
      index === 0 ? { ...team, members: [...team.members, appendedLane.id] } : team
    )),
  };
  const buildLogPlan = `${original.trimEnd()}\n\n## Build log\n\nBuild log stays byte identical.\n`;
  const removeSections = (text, headings) => {
    const lines = text.split('\n');
    const kept = [];
    for (let i = 0; i < lines.length;) {
      if (headings.includes(lines[i].replace(/^## /, ''))) {
        i++;
        while (i < lines.length && !/^## /.test(lines[i])) i++;
      } else {
        kept.push(lines[i]);
        i++;
      }
    }
    return kept.join('\n');
  };
  const assertAppendedLanePlacement = (planText, label) => {
    let result;
    assert.doesNotThrow(() => {
      result = renderLanesPatch(planText, layout);
    }, label);
    const patched = result.text;
    const lanesIndex = patched.indexOf('## Lanes');
    const teamsIndex = patched.indexOf('## Teams');
    const appendedIndex = patched.indexOf('### Lane 1: Appended writer');
    assert.strictEqual((patched.match(/^## Lanes$/gm) || []).length, 1, label);
    assert.strictEqual((patched.match(/^## Teams$/gm) || []).length, 1, label);
    assert.ok(appendedIndex > lanesIndex && appendedIndex < teamsIndex, label);
    assert.strictEqual(
      removeSections(patched, ['Lanes', 'Teams']),
      removeSections(planText, ['Lanes', 'Teams']),
      label
    );
    return patched;
  };

  assertAppendedLanePlacement(original, 'Teams directly follows Lanes');
  const buildLogPatched = assertAppendedLanePlacement(buildLogPlan, 'Build log follows Teams');
  assert.ok(buildLogPatched.indexOf('## Build log') > buildLogPatched.indexOf('## Teams'));

  const overrideLayout = {
    ...layout,
    overrides: [{
      slotId: 'L0',
      code: 'pool-full',
      message: 'kept for the fixture.',
      keptAt: '2026-09-07T00:00Z',
    }],
  };
  const overridden = renderLanesPatch(original, overrideLayout).text;
  const overriddenTeamsIndex = overridden.indexOf('## Teams');
  const overriddenDecisionsIndex = overridden.indexOf('## Decisions log');
  assert.strictEqual((overridden.match(/^## Lanes$/gm) || []).length, 1);
  assert.strictEqual((overridden.match(/^## Teams$/gm) || []).length, 1);
  assert.strictEqual((overridden.match(/^## Decisions log$/gm) || []).length, 1);
  assert.ok(overridden.indexOf('### Lane 1: Appended writer') < overriddenTeamsIndex);
  assert.ok(overriddenDecisionsIndex > overriddenTeamsIndex);
  assert.strictEqual(
    removeSections(overridden, ['Lanes', 'Teams', 'Decisions log']),
    removeSections(original, ['Lanes', 'Teams', 'Decisions log'])
  );
});

test('renderLanesPatch keeps appended lanes inside Lanes before a new Decisions log and Teams insertion', () => {
  const fixturePath = join(FIXTURES_DIR, 'lanes-no-teams-no-decisions.md');
  const original = readFileSync(fixturePath, 'utf8');
  const layout = {
    schemaVersion: 2,
    title: 'Lanes Without Teams Fixture',
    runner: 'coordinator',
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: 'keep the plan moving',
      members: ['L0', 'L1'],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [
      { id: 'L0', role: 'writer', title: 'Existing writer', modelId: 'sonnet-5', effort: 'high', teamId: 'build', dependsOn: [] },
      { id: 'L1', role: 'writer', title: 'Appended writer', modelId: 'sonnet-5', effort: 'high', teamId: 'build', dependsOn: [] },
    ],
    overrides: [{
      slotId: 'L1',
      code: 'pool-full',
      message: 'kept for the placement fixture.',
      keptAt: '2026-09-07T00:00Z',
    }],
  };
  const first = renderLanesPatch(original, layout);
  const lanesIndex = first.text.indexOf('## Lanes');
  const teamsIndex = first.text.indexOf('## Teams');
  const decisionsIndex = first.text.indexOf('## Decisions log');
  const appendedIndex = first.text.indexOf('### Lane 1: Appended writer');
  const overrideLine = '- 2026-09-07T00:00Z: kept pool-full on L1: kept for the placement fixture.';

  assert.deepStrictEqual(parsePlanLanes(first.text).lanes.map((lane) => lane.id), ['L0', 'L1']);
  assert.ok(teamsIndex < lanesIndex, 'Teams must be inserted directly above Lanes');
  assert.strictEqual(
    first.text.slice(teamsIndex, lanesIndex).match(/^## /gm).length,
    1,
    'only Teams may sit between the Teams and Lanes headings'
  );
  assert.ok(appendedIndex > lanesIndex && appendedIndex < decisionsIndex, 'the appended lane must stay in Lanes before Decisions');
  assert.ok(decisionsIndex > lanesIndex, 'the new Decisions log must follow Lanes');
  assert.ok(first.text.indexOf(overrideLine) > decisionsIndex, 'the kept override must be in Decisions');
  assert.deepStrictEqual(first.report.appended, ['L1']);

  const second = renderLanesPatch(first.text, layout);
  assert.deepStrictEqual(second.report.appended, []);
  assert.strictEqual(second.text, first.text);
});

test('renderLanesPatch keeps C7 placement behavior across Teams fixtures and the Decisions flush shape', () => {
  const fixtureNames = ['teams-above-lanes.md', 'teams-below-lanes.md', 'teams-last-section.md'];
  for (const fixtureName of fixtureNames) {
    const original = readFileSync(join(FIXTURES_DIR, fixtureName), 'utf8');
    const parsed = parsePlanLanes(original);
    const teams = parsePlanTeams(original).teams;
    const baseLayout = layoutFromParsedPlan(
      { ...parsed, teams },
      { planId: 'fixture', targetDocsDir: '/Users/anthony/Projects/docs' }
    );
    const appendedLane = {
      id: 'L1',
      role: 'writer',
      title: 'Appended writer',
      modelId: 'sonnet-5',
      effort: 'high',
      teamId: baseLayout.teams[0].id,
      dependsOn: [],
    };
    const layout = {
      ...baseLayout,
      lanes: [...baseLayout.lanes, appendedLane],
      teams: baseLayout.teams.map((team, index) => (
        index === 0 ? { ...team, members: [...team.members, appendedLane.id] } : team
      )),
      overrides: [{ slotId: 'L1', code: 'pool-full', message: 'kept for C7.', keptAt: '2026-09-07T00:00Z' }],
    };
    const result = renderLanesPatch(original, layout);
    const lanesIndex = result.text.indexOf('## Lanes');
    const teamsIndex = result.text.indexOf('## Teams');
    const decisionsIndex = result.text.indexOf('## Decisions log');
    const appendedIndex = result.text.indexOf('### Lane 1: Appended writer');

    assert.ok(lanesSectionOf(result.text).includes('### Lane 1: Appended writer'), fixtureName);
    assert.ok(appendedIndex > lanesIndex, fixtureName);
    if (teamsIndex > lanesIndex) assert.ok(appendedIndex < teamsIndex, fixtureName);
    assert.ok(decisionsIndex > lanesIndex, fixtureName);
    assert.deepStrictEqual(parsePlanLanes(result.text).lanes.map((lane) => lane.id), ['L0', 'L1'], fixtureName);
  }

  const flushExisting = [
    '# Flush Decisions Plan',
    '',
    '## Decisions log',
    '',
    '- Existing decision',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
  ].join('\n');
  const flushLayout = {
    schemaVersion: 2,
    title: 'Flush Decisions Plan',
    runner: 'coordinator',
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: '',
      members: [],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [],
    overrides: [{ slotId: 'team:build', code: 'team-empty', message: 'kept for C7.', keptAt: '2026-09-07T00:00Z' }],
  };
  const flush = renderLanesPatch(flushExisting, flushLayout);
  const flushOverride = '- 2026-09-07T00:00Z: kept team-empty on team:build: kept for C7.';
  const flushOverrideIndex = flush.text.indexOf(flushOverride);
  const flushTeamsIndex = flush.text.indexOf('## Teams');
  const flushLanesIndex = flush.text.indexOf('## Lanes');
  assert.ok(flushOverrideIndex > flush.text.indexOf('## Decisions log') && flushOverrideIndex < flushTeamsIndex);
  assert.ok(flushTeamsIndex < flushLanesIndex);
});

test('renderLanesPatch preserves an authored Teams section for version 1 without teams and rewrites it for version 2', () => {
  const fixturePath = join(FIXTURES_DIR, 'teams-above-lanes.md');
  const original = readFileSync(fixturePath, 'utf8');
  const version1 = {
    schemaVersion: 1,
    title: 'Teams Above Lanes Fixture',
    runner: 'coordinator',
    lanes: [{ id: 'L0', role: 'writer', title: 'Writer', modelId: 'sonnet-5', effort: 'high', dependsOn: [] }],
    overrides: [],
  };
  const v1Result = renderLanesPatch(original, version1);
  const teamsStart = original.indexOf('## Teams');
  const lanesStart = original.indexOf('## Lanes');
  assert.strictEqual(v1Result.text.slice(teamsStart, lanesStart), original.slice(teamsStart, lanesStart));
  assert.strictEqual(v1Result.report.teamsRewritten, false);
  assert.strictEqual(v1Result.report.teamsProseDropped, false);

  const v2Result = renderLanesPatch(original, { ...version1, schemaVersion: 2 });
  assert.strictEqual(v2Result.report.teamsRewritten, true);
  assert.strictEqual(v2Result.report.teamsProseDropped, false);
  assert.notStrictEqual(v2Result.text.slice(teamsStart, lanesStart), original.slice(teamsStart, lanesStart));
});

test('renderLanesPatch synthesizes Lanes after an existing Teams section', () => {
  const fixturePath = join(FIXTURES_DIR, 'teams-no-lanes.md');
  const original = readFileSync(fixturePath, 'utf8');
  const layout = {
    schemaVersion: 2,
    title: 'Teams Without Lanes Fixture',
    planId: 'teams-without-lanes',
    targetDocsDir: '/Users/anthony/Projects/docs',
    runner: 'coordinator',
    coordinator: { modelId: 'fable-5-1' },
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: 'build the plan',
      members: ['L0', 'L1'],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [
      { id: 'L0', role: 'writer', title: 'Existing writer', modelId: 'sonnet-5', effort: 'high', teamId: 'build', dependsOn: [] },
      { id: 'L1', role: 'writer', title: 'Appended writer', modelId: 'sonnet-5', effort: 'high', teamId: 'build', dependsOn: [] },
    ],
    overrides: [],
  };

  const first = renderLanesPatch(original, layout);
  assert.deepStrictEqual(parsePlanLanes(first.text).lanes.map((lane) => lane.id), ['L0', 'L1']);
  assert.deepStrictEqual(parsePlanTeams(first.text).teams.map((team) => team.id), ['build']);
  assert.deepStrictEqual(parsePlanTeams(first.text).teams[0].members, ['L0', 'L1']);

  const teamsIndex = first.text.indexOf('## Teams');
  const lanesIndex = first.text.indexOf('## Lanes');
  assert.ok(teamsIndex < lanesIndex, 'the synthesized Lanes section must follow Teams');
  assert.deepStrictEqual(first.report.appended, ['L0', 'L1']);

  const second = renderLanesPatch(first.text, layout);
  assert.deepStrictEqual(second.report.appended, []);
  assert.strictEqual(second.text, first.text);
});

test('renderLanesPatch orders Decisions overrides before Teams insertion at a shared index', () => {
  const existing = [
    '# Flush Decisions Plan',
    '',
    '## Decisions log',
    '',
    '- Existing decision',
    '## Lanes',
    '',
    'Runner: coordinator',
    '',
  ].join('\n');
  const layout = {
    schemaVersion: 2,
    title: 'Flush Decisions Plan',
    runner: 'coordinator',
    teams: [{
      id: 'build',
      name: 'Build',
      mandate: '',
      members: [],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
    lanes: [],
    overrides: [{
      slotId: 'team:build',
      code: 'team-empty',
      message: 'kept for the fixture.',
      keptAt: '2026-09-07T00:00Z',
    }],
  };

  const first = renderLanesPatch(existing, layout);
  const overrideLine = '- 2026-09-07T00:00Z: kept team-empty on team:build: kept for the fixture.';
  const decisionsIndex = first.text.indexOf('## Decisions log');
  const overrideIndex = first.text.indexOf(overrideLine);
  const teamsIndex = first.text.indexOf('## Teams');
  const lanesIndex = first.text.indexOf('## Lanes');
  assert.ok(overrideIndex > decisionsIndex && overrideIndex < teamsIndex);
  assert.ok(teamsIndex < lanesIndex);
  assert.ok(!first.text.slice(teamsIndex, lanesIndex).includes('## Decisions log'));

  const second = renderLanesPatch(first.text, layout);
  assert.strictEqual(second.report.teamsProseDropped, false);
  assert.ok(second.text.includes(overrideLine));
  assert.strictEqual(second.text, first.text);
});

test('renderLanesPatch collapses the Teams and Decisions seam blank line on its first pass', () => {
  const original = readFileSync(join(FIXTURES_DIR, 'teams-below-lanes.md'), 'utf8');
  const parsedLanes = parsePlanLanes(original);
  const parsedTeams = parsePlanTeams(original).teams;
  const layout = {
    ...layoutFromParsedPlan(
      { ...parsedLanes, teams: parsedTeams },
      { planId: 'fixture', targetDocsDir: '/Users/anthony/Projects/docs' },
    ),
    overrides: [{
      slotId: 'L0',
      code: 'pool-full',
      message: 'kept for the fixture.',
      keptAt: '2026-09-07T00:00Z',
    }],
  };

  const first = renderLanesPatch(original, layout).text;
  const second = renderLanesPatch(first, layout).text;
  assert.strictEqual(first, second);

  const teamsStart = first.indexOf('## Teams');
  const decisionsStart = first.indexOf('## Decisions log');
  const teamsSection = first.slice(teamsStart, decisionsStart);
  assert.strictEqual(teamsSection.match(/\n\n+$/)?.[0], '\n\n');
});
