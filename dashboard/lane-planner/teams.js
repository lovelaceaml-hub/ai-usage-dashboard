// @ts-check
/**
 * Lane Planner teams: TEAM_DEFAULTS, team helpers and plan-team parsing.
 * Moved verbatim from app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md). Imports no split
 * module, so state.js may call makeTeam() while it loads.
 */
import * as catalogMod from './catalog.js';
import * as generatorMod from './generator.js';

const TEAM_DEFAULTS = catalogMod.TEAM_DEFAULTS || Object.freeze({
  maxRounds: 3,
  stopOn: 'the landing review returns PASS',
  review: Object.freeze({ modelId: 'sonnet-5', effort: 'high' }),
});

export function makeTeamFallback(partial) {
  const p = partial || {};
  return {
    id: p.id || 'team-1',
    name: p.name || 'New Team',
    mandate: p.mandate != null ? String(p.mandate) : '',
    members: Array.isArray(p.members) ? [...p.members] : [],
    review: p.review === null
      ? null
      : (p.review ? { modelId: p.review.modelId, effort: p.review.effort || 'high' } : { ...TEAM_DEFAULTS.review }),
    loop: {
      maxRounds: p.loop && typeof p.loop.maxRounds === 'number' ? p.loop.maxRounds : 3,
      judge: p.loop && p.loop.judge ? { modelId: p.loop.judge.modelId, effort: p.loop.judge.effort || 'high' } : null,
      stopOn: p.loop && p.loop.stopOn != null ? String(p.loop.stopOn) : null,
    },
    handsTo: Array.isArray(p.handsTo) ? p.handsTo.filter((id) => id !== p.id) : [],
    dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.filter((id) => id !== p.id) : [],
  };
}

function makeTeam(partial) {
  if (typeof catalogMod.makeTeam === 'function') {
    return catalogMod.makeTeam(partial);
  }
  return makeTeamFallback(partial);
}

function migrateLayout(layout) {
  if (typeof generatorMod.migrateLayout === 'function') {
    return generatorMod.migrateLayout(layout);
  }
  if (!layout) return layout;
  const l = { ...layout, schemaVersion: 2 };
  const lanes = Array.isArray(l.lanes) ? l.lanes.map((x) => ({ ...x })) : [];
  if (Array.isArray(l.teams) && l.teams.length > 0) {
    const teams = l.teams.map((t) => ({ ...t, members: Array.isArray(t.members) ? [...t.members] : [] }));
    const allMembers = new Set();
    for (const t of teams) {
      for (const m of t.members) allMembers.add(m);
    }
    for (const lane of lanes) {
      if (!lane.teamId || !allMembers.has(lane.id)) {
        lane.teamId = teams[0].id;
        if (!teams[0].members.includes(lane.id)) {
          teams[0].members.push(lane.id);
        }
      }
    }
    l.teams = teams;
    l.lanes = lanes;
    return l;
  }
  const nonIntegrationLanes = lanes.filter((lane) => lane.role !== 'integration');
  const integrationLanes = lanes.filter((lane) => lane.role === 'integration');
  const teamAll = {
    id: 'all-lanes',
    name: 'All lanes',
    mandate: '',
    members: nonIntegrationLanes.map((lane) => lane.id),
    review: null,
    loop: { maxRounds: 3, judge: null, stopOn: null },
    handsTo: [],
    dependsOn: [],
  };
  const teamInt = {
    id: 'integration',
    name: 'Integration',
    mandate: '',
    members: integrationLanes.map((lane) => lane.id),
    review: null,
    loop: { maxRounds: 3, judge: null, stopOn: null },
    handsTo: [],
    dependsOn: [],
  };
  for (const lane of nonIntegrationLanes) lane.teamId = 'all-lanes';
  for (const lane of integrationLanes) lane.teamId = 'integration';
  l.teams = [];
  if (nonIntegrationLanes.length > 0 || lanes.length === 0) l.teams.push(teamAll);
  if (integrationLanes.length > 0) l.teams.push(teamInt);
  l.lanes = lanes;
  return l;
}

function parsePlanTeams(planText) {
  if (typeof generatorMod.parsePlanTeams === 'function') {
    return generatorMod.parsePlanTeams(planText);
  }
  const teams = [];
  const warnings = [];
  if (!planText || typeof planText !== 'string') return { teams, warnings };
  const sectionMatch = /(?:^|\n)##\s+Teams\b[ \t]*\n?([\s\S]*?)(?=\n##\s+|$)/i.exec(planText);
  const teamsText = sectionMatch ? sectionMatch[1] : '';
  const teamHeaderRegex = /^### Team:\s*(.+)$/gm;
  let inTeams = true;
  const lines = teamsText.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s+Teams\b/i.test(trimmed)) {
      inTeams = true;
      continue;
    }
    if (inTeams && /^##\s+/.test(trimmed) && !/^###/.test(trimmed)) {
      inTeams = false;
      continue;
    }
    if (inTeams && /^####\s+/.test(trimmed)) {
      warnings.push(`team-nested: nested heading is not part of the generated Teams format: ${trimmed}`);
    }
  }
  let match;
  while ((match = teamHeaderRegex.exec(teamsText)) !== null) {
    const name = match[1].trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'team';
    teams.push({
      id,
      name,
      mandate: '',
      members: [],
      review: null,
      loop: { maxRounds: 3, judge: null, stopOn: null },
      handsTo: [],
      dependsOn: [],
    });
  }
  const seenIds = new Set();
  for (const team of teams) {
    if (seenIds.has(team.id)) warnings.push(`team-duplicate-id: duplicate team id "${team.id}"`);
    seenIds.add(team.id);
  }
  return { teams, warnings };
}

export { TEAM_DEFAULTS, makeTeam, migrateLayout, parsePlanTeams };
