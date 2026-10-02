import test from 'node:test';
import assert from 'node:assert';

import { TEAM_DEFAULTS, makeTeam } from '../dashboard/lane-planner/catalog.js';
import { checkLayout } from '../dashboard/lane-planner/rules.js';
import { parsePlanTeams, renderTeamsSection } from '../dashboard/lane-planner/generator.js';

const EM_DASH = String.fromCharCode(0x2014);
const EN_DASH = String.fromCharCode(0x2013);

function assertNoEmOrEnDash(text, label) {
  assert.ok(!text.includes(EM_DASH), `${label} contains an em dash`);
  assert.ok(!text.includes(EN_DASH), `${label} contains an en dash`);
}

test('TEAM_DEFAULTS matches Settled interfaces and is frozen', () => {
  assert.strictEqual(TEAM_DEFAULTS.maxRounds, 3);
  assert.strictEqual(TEAM_DEFAULTS.stopOn, 'the landing review returns PASS');
  assert.deepStrictEqual(TEAM_DEFAULTS.review, { modelId: 'opus-5-5', effort: 'high' });
  assert.ok(Object.isFrozen(TEAM_DEFAULTS));
  assert.ok(Object.isFrozen(TEAM_DEFAULTS.review));
  assertNoEmOrEnDash(JSON.stringify(TEAM_DEFAULTS), 'TEAM_DEFAULTS');
});

test('makeTeam returns a fully defaulted team object and never mutates its argument', () => {
  const input = { id: 'recon', name: 'Recon' };
  const team = makeTeam(input);

  assert.strictEqual(team.id, 'recon');
  assert.strictEqual(team.name, 'Recon');
  assert.strictEqual(team.mandate, '');
  assert.deepStrictEqual(team.members, []);
  assert.deepStrictEqual(team.review, { modelId: 'opus-5-5', effort: 'high' });
  assert.strictEqual(team.loop.maxRounds, 3);
  assert.strictEqual(team.loop.judge, null);
  assert.strictEqual(team.loop.stopOn, null);
  assert.deepStrictEqual(team.handsTo, []);
  assert.deepStrictEqual(team.dependsOn, []);

  // Assert input was not mutated
  assert.strictEqual(input.id, 'recon');
  assert.strictEqual(input.name, 'Recon');
  assert.strictEqual(input.mandate, undefined);
  assert.strictEqual(input.members, undefined);
  assert.strictEqual(input.review, undefined);
  assert.strictEqual(input.loop, undefined);

  // Assert members array is a fresh copy
  team.members.push('L0');
  const secondTeam = makeTeam(input);
  assert.deepStrictEqual(secondTeam.members, []);
});

test('makeTeam respects explicitly provided partial fields', () => {
  const team = makeTeam({
    id: 'build',
    name: 'Build Team',
    mandate: 'ship working skeleton first',
    members: ['L1', 'L2'],
    review: null,
    loop: { maxRounds: 1, judge: null, stopOn: null },
    handsTo: ['integration'],
    dependsOn: ['recon'],
    customField: 'preserved',
  });

  assert.strictEqual(team.id, 'build');
  assert.strictEqual(team.name, 'Build Team');
  assert.strictEqual(team.mandate, 'ship working skeleton first');
  assert.deepStrictEqual(team.members, ['L1', 'L2']);
  assert.strictEqual(team.review, null);
  assert.strictEqual(team.loop.maxRounds, 1);
  assert.strictEqual(team.loop.judge, null);
  assert.strictEqual(team.loop.stopOn, null);
  assert.deepStrictEqual(team.handsTo, ['integration']);
  assert.deepStrictEqual(team.dependsOn, ['recon']);
  assert.strictEqual(team.customField, 'preserved');
});

test('makeTeam leaves a bare loop unset and fills stopOn only for a judged loop', () => {
  const bare = makeTeam({ id: 'bare', name: 'Bare' });
  assert.deepStrictEqual(bare.loop, {
    maxRounds: TEAM_DEFAULTS.maxRounds,
    judge: null,
    stopOn: null,
  });
  const bareWarnings = checkLayout({ lanes: [], teams: [bare] }, {});
  assert.ok(!bareWarnings.some((warning) => warning.code === 'team-loop-half-set'));

  const judged = makeTeam({
    id: 'judged',
    name: 'Judged',
    loop: { judge: { modelId: 'opus-5', effort: 'high' } },
  });
  assert.strictEqual(judged.loop.stopOn, TEAM_DEFAULTS.stopOn);
  assert.strictEqual(
    makeTeam({ id: 'unjudged', loop: { stopOn: '' } }).loop.stopOn,
    null
  );
});

test('checkLayout fires team-empty when a team has no members', () => {
  const layout = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [
      {
        id: 'empty-team',
        name: 'Empty Team',
        members: [],
      },
    ],
  };

  const warnings = checkLayout(layout, {});
  const emptyWarning = warnings.find((w) => w.code === 'team-empty');

  assert.ok(emptyWarning, 'expected team-empty warning');
  assert.strictEqual(emptyWarning.slotId, null);
  assert.strictEqual(emptyWarning.teamId, 'empty-team');
  assert.match(emptyWarning.message, /Empty Team/);
  assertNoEmOrEnDash(emptyWarning.message, 'team-empty message');
});

test('checkLayout reserves an empty all-lanes team for an integration-only landing board', () => {
  const integrationOnly = {
    lanes: [{ id: 'L0', role: 'integration', modelId: 'fable-5-1' }],
    teams: [
      { id: 'all-lanes', name: 'All lanes', members: [] },
      { id: 'integration', name: 'Integration', members: ['L0'] },
    ],
  };
  const integrationOnlyWarnings = checkLayout(integrationOnly, {});
  assert.ok(!integrationOnlyWarnings.some((warning) => warning.code === 'team-empty'));

  const withCustomEmpty = {
    ...integrationOnly,
    teams: [...integrationOnly.teams, { id: 'custom', name: 'Custom', members: [] }],
  };
  const customWarnings = checkLayout(withCustomEmpty, {}).filter((warning) => warning.code === 'team-empty');
  assert.deepStrictEqual(customWarnings.map((warning) => warning.teamId), ['custom']);

  const withWriter = {
    ...integrationOnly,
    lanes: [
      ...integrationOnly.lanes,
      { id: 'L1', role: 'writer', modelId: 'gpt-5.6-luna' },
    ],
    teams: [
      { id: 'all-lanes', name: 'All lanes', members: [] },
      { id: 'integration', name: 'Integration', members: ['L0'] },
      { id: 'build', name: 'Build', members: ['L1'] },
    ],
  };
  const writerWarnings = checkLayout(withWriter, {}).filter((warning) => warning.code === 'team-empty');
  assert.deepStrictEqual(writerWarnings.map((warning) => warning.teamId), ['all-lanes']);
});

test('checkLayout fires team-reviews-own-model when team review model equals a member model', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5' },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
    teams: [
      {
        id: 'build',
        name: 'Build',
        members: ['L1'],
        review: { modelId: 'sonnet-5', effort: 'high' },
      },
    ],
  };

  const warnings = checkLayout(layout, {});
  const reviewWarning = warnings.find((w) => w.code === 'team-reviews-own-model');

  assert.ok(reviewWarning, 'expected team-reviews-own-model warning');
  assert.strictEqual(reviewWarning.slotId, null);
  assert.strictEqual(reviewWarning.teamId, 'build');
  assert.match(reviewWarning.message, /Sonnet 5/);
  assertNoEmOrEnDash(reviewWarning.message, 'team-reviews-own-model message');
});

test('checkLayout does not fire team-reviews-own-model when review model differs from member models', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5' },
      { id: 'L1', role: 'writer', modelId: 'gemini-3.8-flash' },
    ],
    teams: [
      {
        id: 'build',
        name: 'Build',
        members: ['L1'],
        review: { modelId: 'sonnet-5', effort: 'high' },
      },
    ],
  };

  const warnings = checkLayout(layout, {});
  assert.ok(!warnings.some((w) => w.code === 'team-reviews-own-model'));
});

test('checkLayout fires team-judge-is-member when loop judge model equals a member model', () => {
  const layout = {
    lanes: [
      { id: 'L0', role: 'critic', modelId: 'opus-5' },
      { id: 'L1', role: 'writer', modelId: 'sonnet-5' },
    ],
    teams: [
      {
        id: 'build',
        name: 'Build',
        members: ['L1'],
        loop: {
          maxRounds: 3,
          judge: { modelId: 'sonnet-5', effort: 'high' },
          stopOn: 'all tests pass',
        },
      },
    ],
  };

  const warnings = checkLayout(layout, {});
  const judgeWarning = warnings.find((w) => w.code === 'team-judge-is-member');

  assert.ok(judgeWarning, 'expected team-judge-is-member warning');
  assert.strictEqual(judgeWarning.slotId, null);
  assert.strictEqual(judgeWarning.teamId, 'build');
  assert.match(judgeWarning.message, /Sonnet 5/);
  assertNoEmOrEnDash(judgeWarning.message, 'team-judge-is-member message');
});

test('checkLayout fires team-loop-half-set when judge is set without stop condition, and vice versa', () => {
  // Case A: Judge set, stopOn missing or none
  const layoutA = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        members: ['L0'],
        loop: {
          maxRounds: 3,
          judge: { modelId: 'sonnet-5', effort: 'high' },
          stopOn: null,
        },
      },
    ],
  };

  const warningsA = checkLayout(layoutA, {});
  const halfSetA = warningsA.find((w) => w.code === 'team-loop-half-set');
  assert.ok(halfSetA, 'expected team-loop-half-set warning for judge without stop condition');
  assert.strictEqual(halfSetA.slotId, null);
  assert.strictEqual(halfSetA.teamId, 'recon');
  assert.match(halfSetA.message, /no stop condition/);
  assertNoEmOrEnDash(halfSetA.message, 'team-loop-half-set message A');

  // Case B: Stop condition set, judge missing
  const layoutB = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        members: ['L0'],
        loop: {
          maxRounds: 3,
          judge: null,
          stopOn: 'all tests green',
        },
      },
    ],
  };

  const warningsB = checkLayout(layoutB, {});
  const halfSetB = warningsB.find((w) => w.code === 'team-loop-half-set');
  assert.ok(halfSetB, 'expected team-loop-half-set warning for stop condition without judge');
  assert.strictEqual(halfSetB.slotId, null);
  assert.strictEqual(halfSetB.teamId, 'recon');
  assert.match(halfSetB.message, /no judge/);
  assertNoEmOrEnDash(halfSetB.message, 'team-loop-half-set message B');

  // Case C: Neither set (judge null, stopOn null) -> no warning
  const layoutC = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        members: ['L0'],
        loop: {
          maxRounds: 1,
          judge: null,
          stopOn: null,
        },
      },
    ],
  };
  const warningsC = checkLayout(layoutC, {});
  assert.ok(!warningsC.some((w) => w.code === 'team-loop-half-set'));
});

test('checkLayout fires team-edge-unknown when handsTo or dependsOn names a team id that does not exist', () => {
  const layout = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [
      {
        id: 'recon',
        name: 'Recon',
        members: ['L0'],
        handsTo: ['nonexistent-team-a'],
        dependsOn: ['nonexistent-team-b'],
      },
    ],
  };

  const warnings = checkLayout(layout, {});
  const edgeWarnings = warnings.filter((w) => w.code === 'team-edge-unknown');

  assert.strictEqual(edgeWarnings.length, 2);
  assert.ok(edgeWarnings.some((w) => w.message.includes('nonexistent-team-a')));
  assert.ok(edgeWarnings.some((w) => w.message.includes('nonexistent-team-b')));
  for (const w of edgeWarnings) {
    assert.strictEqual(w.slotId, null);
    assert.strictEqual(w.teamId, 'recon');
    assertNoEmOrEnDash(w.message, 'team-edge-unknown message');
  }
});

test('checkLayout fires a self team-edge warning for handsTo and dependsOn', () => {
  const layout = {
    lanes: [{ id: 'L0', role: 'critic', modelId: 'opus-5' }],
    teams: [{ id: 'recon', name: 'Recon', members: ['L0'], handsTo: ['recon'], dependsOn: ['recon'] }],
  };
  const warnings = checkLayout(layout, {}).filter((warning) => warning.code === 'team-edge-unknown');
  assert.strictEqual(warnings.length, 2);
  for (const warning of warnings) {
    assert.match(warning.message, /cannot hand to or depend on itself/);
  }
});

test('parsePlanTeams parses ### Team: headers outside fences and ignores fenced samples', () => {
  const planText = [
    '# Test Plan',
    '',
    '## Context',
    'Some context.',
    '',
    '```markdown',
    '### Team: Fenced Example (fenced-id)',
    'Members: L99',
    '```',
    '',
    '## Teams',
    '',
    '### Team: Recon (recon)',
    'Mandate: attack the plan and gather evidence before code moves',
    'Members: L0',
    'Review: none',
    'Loop: max 1 round; judge: none; stop on: none',
    'Hands to: build',
    'Depends on: none',
    '',
    '### Team: Build (build)',
    'Mandate: implement features and tests',
    'Members: L1, L2',
    'Review: Claude/Sonnet 5 · high',
    'Loop: max 3 rounds; judge: Claude/Opus 5 · high; stop on: the landing review returns PASS',
    'Hands to: integration',
    'Depends on: recon',
    '',
    '## Lanes',
    '',
    '### Lane 0: Attack',
    '',
  ].join('\n');

  const { teams, warnings } = parsePlanTeams(planText);

  assert.strictEqual(warnings.length, 0);
  assert.strictEqual(teams.length, 2);

  const recon = teams[0];
  assert.strictEqual(recon.id, 'recon');
  assert.strictEqual(recon.name, 'Recon');
  assert.strictEqual(recon.mandate, 'attack the plan and gather evidence before code moves');
  assert.deepStrictEqual(recon.members, ['L0']);
  assert.strictEqual(recon.review, null);
  assert.strictEqual(recon.loop.maxRounds, 1);
  assert.strictEqual(recon.loop.judge, null);
  assert.strictEqual(recon.loop.stopOn, null);
  assert.deepStrictEqual(recon.handsTo, ['build']);
  assert.deepStrictEqual(recon.dependsOn, []);

  const build = teams[1];
  assert.strictEqual(build.id, 'build');
  assert.strictEqual(build.name, 'Build');
  assert.strictEqual(build.mandate, 'implement features and tests');
  assert.deepStrictEqual(build.members, ['L1', 'L2']);
  assert.deepStrictEqual(build.review, { modelId: 'sonnet-5', effort: 'high' });
  assert.strictEqual(build.loop.maxRounds, 3);
  assert.deepStrictEqual(build.loop.judge, { modelId: 'opus-5', effort: 'high' });
  assert.strictEqual(build.loop.stopOn, 'the landing review returns PASS');
  assert.deepStrictEqual(build.handsTo, ['integration']);
  assert.deepStrictEqual(build.dependsOn, ['recon']);
});

test('parsePlanTeams produces a team-nested warning for a #### header inside ## Teams and ignores it', () => {
  const planText = [
    '# Test Plan',
    '',
    '## Teams',
    '',
    '### Team: Main Team (main)',
    'Members: L0',
    '',
    '#### Subteam: Nested Team (sub)',
    'Members: L1',
    '',
    '## Lanes',
  ].join('\n');

  const { teams, warnings } = parsePlanTeams(planText);

  assert.strictEqual(teams.length, 1);
  assert.strictEqual(teams[0].id, 'main');
  assert.ok(!teams.some((t) => t.id === 'sub'));

  const nestedWarning = warnings.find((w) => w.code === 'team-nested');
  assert.ok(nestedWarning, 'expected team-nested warning');
  assert.match(nestedWarning.message, /Subteam/);
  assertNoEmOrEnDash(nestedWarning.message, 'team-nested message');
});

test('team fields collapse embedded newlines during rendering and parse back as one line', () => {
  const mandate = 'ship the skeleton\nthen verify the landing review';
  const text = renderTeamsSection({
    lanes: [{ id: 'L0', modelId: 'sonnet-5' }],
    teams: [{
      id: 'build',
      name: 'Build',
      mandate,
      members: ['L0'],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    }],
  });
  assert.ok(text.includes('Mandate: ship the skeleton then verify the landing review'));
  assert.deepStrictEqual(parsePlanTeams(text).teams[0].mandate, 'ship the skeleton then verify the landing review');
});

test('parsePlanTeams preserves uppercase NONE mandates and round trips the lowercase empty sentinel', () => {
  const firstSection = renderTeamsSection({
    teams: [
      { id: 'literal-none', name: 'Literal None', mandate: 'NONE' },
      { id: 'empty', name: 'Empty', mandate: '' },
    ],
  });
  const firstParsed = parsePlanTeams(firstSection).teams;

  assert.ok(firstSection.includes('Mandate: NONE'));
  assert.ok(firstSection.includes('Mandate: none'));
  assert.strictEqual(firstParsed[0].mandate, 'NONE');
  assert.strictEqual(firstParsed[1].mandate, '');

  const secondSection = renderTeamsSection({ teams: firstParsed });
  const secondParsed = parsePlanTeams(secondSection).teams;
  assert.strictEqual(secondSection, firstSection);
  assert.strictEqual(secondParsed[0].mandate, 'NONE');
  assert.strictEqual(secondParsed[1].mandate, '');
});

test('parsePlanTeams ignores unrecognised team prose and keeps the first duplicate id', () => {
  const text = [
    '## Teams',
    '',
    '### Team: First (build)',
    'Mandate: first mandate',
    'Unrecognised note that is not a team field',
    'Members: L0',
    'Review: none',
    'Loop: max 3 rounds; judge: none; stop on: none',
    'Hands to: none',
    'Depends on: none',
    '',
    '### Team: Second (build)',
    'Mandate: second mandate',
    'Members: L1',
    'Review: none',
    'Loop: max 3 rounds; judge: none; stop on: none',
    'Hands to: none',
    'Depends on: none',
    '',
    '## Lanes',
  ].join('\n');
  const parsed = parsePlanTeams(text);
  assert.deepStrictEqual(parsed.teams.map((team) => team.id), ['build']);
  assert.strictEqual(parsed.teams[0].mandate, 'first mandate');
  const duplicateWarning = parsed.warnings.find((warning) => warning.code === 'team-duplicate-id');
  assert.ok(duplicateWarning);
  assert.strictEqual(duplicateWarning.teamId, 'build');
});

test('long bare team names derive a capped id and stay stable across render and parse cycles', () => {
  const longName = 'a'.repeat(90);
  const firstSection = renderTeamsSection({
    teams: [{ id: longName, name: longName }],
  });
  const firstParsed = parsePlanTeams(firstSection).teams[0];

  assert.strictEqual(firstParsed.id, 'a'.repeat(40));
  assert.ok(firstParsed.id.length <= 40);
  assert.match(firstParsed.id, /^[a-z0-9][a-z0-9-]{1,39}$/);

  const secondSection = renderTeamsSection({ teams: [firstParsed] });
  const secondParsed = parsePlanTeams(secondSection).teams[0];
  const thirdSection = renderTeamsSection({ teams: [secondParsed] });

  assert.ok(secondSection.includes('(' + firstParsed.id + ')'));
  assert.strictEqual(secondParsed.id, firstParsed.id);
  assert.strictEqual(thirdSection, secondSection);
  assert.strictEqual(parsePlanTeams(thirdSection).teams[0].id, firstParsed.id);
});

test('one character bare team names use the fallback id and stay stable across cycles', () => {
  const firstSection = renderTeamsSection({
    teams: [{ id: 'X', name: 'X' }],
  });
  const firstParsed = parsePlanTeams(firstSection).teams[0];

  assert.strictEqual(firstParsed.id, 'team-1');
  assert.match(firstParsed.id, /^[a-z0-9][a-z0-9-]{1,39}$/);

  const secondSection = renderTeamsSection({ teams: [firstParsed] });
  const secondParsed = parsePlanTeams(secondSection).teams[0];
  const thirdSection = renderTeamsSection({ teams: [secondParsed] });

  assert.strictEqual(secondParsed.id, firstParsed.id);
  assert.strictEqual(thirdSection, secondSection);
});

test('short ordinary bare team names keep their existing derived id', () => {
  const section = renderTeamsSection({
    teams: [{ id: 'Build Team', name: 'Build Team' }],
  });

  assert.strictEqual(parsePlanTeams(section).teams[0].id, 'build-team');
});
