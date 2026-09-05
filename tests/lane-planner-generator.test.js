import test from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { renderNewPlan, renderLanesPatch, renderLaneSeeds, renderKickoff } from '../dashboard/lane-planner/generator.js';

const FIXTURES_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'lane-planner');
const NEW_RUN_TREE_SCRIPT = '/Users/anthony/.claude/scripts/new-run-tree.sh';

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
  const expectedText = readFileSync(join(FIXTURES_DIR, 'expected-patched-plan.md'), 'utf8');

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
  const layout = { title: 'Lane Planner', lanes: [{ id: 'L0', role: 'critic', title: 'Attack this plan' }] };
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
      { id: 'L0', role: 'writer', title: 'Writer lane' },
      { id: 'L2', role: 'critic', title: 'Attack this plan' },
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
    lanes: [{ id: 'L0', role: 'writer', title: 'Writer lane' }],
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
  const layout = { title: 'Lane Planner', lanes: [{ id: 'L0', role: 'critic', title: 'Attack this plan' }] };
  const text = renderKickoff(layout, '/a/PLAN.md', '/a/runs/x');
  assertNoEmOrEnDash(text, 'renderKickoff output');
});
