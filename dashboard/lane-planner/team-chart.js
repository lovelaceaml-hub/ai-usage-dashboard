// @ts-check
/**
 * Team chart module for the Lane Planner page.
 *
 * Renders an SVG chart representing the orchestrator, teams, lanes,
 * and the four edge kinds between them:
 * - launch: orchestrator starts every team
 * - hands-to: team outputs feed into other teams without blocking
 * - depends-on: team cannot start until prerequisite teams land
 * - loop: team review loops back to orchestrator until stop condition is met
 *
 * Two modes:
 * - planned: interactive editor where clicking a card or pressing Enter
 *   to open the "move to team" menu moves a lane from one team to another.
 * - live: read-only view that maps lane states from /api/lane-planner/run,
 *   coloring cards by state. Unknown or missing state renders as neutral,
 *   never as a success color. Move controls are disabled.
 *
 * Pure module, zero global dependencies, no external libraries.
 */

export const KNOWN_STATES = [
  'planned',
  'running',
  'landed',
  'reviewed',
  'merged',
  'deployed',
  'blocked',
  'unknown',
];

export const STATE_STYLES = {
  planned: { bg: '#E4EAF0', text: '#16233A', border: '#7E93AC' },
  running: { bg: '#F6DCC9', text: '#241207', border: '#D9622B' },
  landed: { bg: '#D9EEE8', text: '#237567', border: '#237567' },
  reviewed: { bg: '#C2E6DC', text: '#165B4F', border: '#165B4F' },
  merged: { bg: '#B3DFD2', text: '#104B40', border: '#104B40' },
  deployed: { bg: '#A3D9C8', text: '#0A3B31', border: '#0A3B31' },
  blocked: { bg: '#F5DCDC', text: '#B23B3B', border: '#B23B3B' },
  unknown: { bg: '#E4EAF0', text: '#57697F', border: '#B9C6D6' },
};

const MIN_GEOMETRY_WIDTH = 1;

let nextChartInstanceId = 0;

/**
 * Returns the color scheme for a given lane state.
 * @param {string} state
 * @returns {{ bg: string, text: string, border: string }}
 */
export function stateStyle(state) {
  const normalized = String(state || '').toLowerCase();
  return STATE_STYLES[normalized] || STATE_STYLES.unknown;
}

/**
 * Moves a lane from its current team to targetTeamId, returning a new layout.
 * Pure function: never mutates input layout or its nested structures.
 *
 * @param {any} layout
 * @param {string} laneId
 * @param {string} targetTeamId
 * @returns {any}
 */
export function moveLane(layout, laneId, targetTeamId) {
  if (!layout || !Array.isArray(layout.teams) || !Array.isArray(layout.lanes)) {
    return layout;
  }
  const targetTeam = layout.teams.find((t) => t.id === targetTeamId);
  if (!targetTeam) return layout;

  const lane = layout.lanes.find((l) => l.id === laneId);
  if (!lane) return layout;

  const currentTeamId = lane.teamId;
  if (currentTeamId === targetTeamId) return layout;

  const nextLanes = layout.lanes.map((l) => {
    if (l.id === laneId) {
      return { ...l, teamId: targetTeamId };
    }
    return { ...l };
  });

  const nextTeams = layout.teams.map((t) => {
    const currentMembers = Array.isArray(t.members) ? t.members : [];
    if (t.id === currentTeamId) {
      return {
        ...t,
        members: currentMembers.filter((id) => id !== laneId),
      };
    }
    if (t.id === targetTeamId) {
      return {
        ...t,
        members: [...currentMembers.filter((id) => id !== laneId), laneId],
      };
    }
    return {
      ...t,
      members: [...currentMembers],
    };
  });

  return {
    ...layout,
    teams: nextTeams,
    lanes: nextLanes,
  };
}

/**
 * Estimates text bounding box in SVG user units.
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {string} [anchor]
 * @returns {{ x1: number, y1: number, x2: number, y2: number, width: number, height: number }}
 */
function estimateBBox(text, x, y, anchor = 'start', charWidth = 6.8) {
  const width = Math.max(16, Math.round(String(text || '').length * charWidth));
  const height = 14;
  let x1 = x;
  if (anchor === 'middle') x1 = Math.round(x - width / 2);
  else if (anchor === 'end') x1 = Math.round(x - width);
  const x2 = x1 + width;
  const y1 = Math.round(y - 11);
  const y2 = Math.round(y + 3);
  return { x1, y1, x2, y2, width, height };
}

/**
 * Truncates SVG text to the available width using the same fixed average
 * character width used by estimateBBox. This keeps geometry checks useful in
 * plain Node tests where browser font measurement is unavailable.
 * @param {any} value
 * @param {number} maxWidth
 * @param {number} charWidth
 * @returns {string}
 */
function truncateSvgText(value, maxWidth, charWidth) {
  const text = String(value || '');
  if (text.length * charWidth <= maxWidth) return text;
  const ellipsis = '\u2026';
  const availableChars = Math.max(
    1,
    Math.floor((maxWidth - charWidth) / charWidth)
  );
  return `${text.slice(0, availableChars).trimEnd()}${ellipsis}`;
}

/**
 * Adds the team and lane title labels that are also rendered in the SVG.
 * @param {any[]} teams
 * @param {(id: string, text: string, x: number, y: number, textAnchor?: string, className?: string, charWidth?: number) => any} addLabel
 */
function addNodeLabels(teams, addLabel) {
  // These fixed average widths represent the 15px team and 13px card fonts.
  // Browser font measurement is not available to the pure geometry function.
  const teamCharWidth = 7.5;
  const cardCharWidth = 6.8;

  teams.forEach((team) => {
    const teamTitle = truncateSvgText(
      team.name || team.id || 'Team',
      Math.max(16, team.width - 36 - 104),
      teamCharWidth
    );
    team.displayName = teamTitle;
    addLabel(
      `team-${team.id}`,
      teamTitle,
      team.x + 36,
      team.y + 33,
      'start',
      'n-title',
      teamCharWidth
    );

    team.lanes.forEach((lane) => {
      const laneTitle = truncateSvgText(
        lane.title || 'untitled',
        Math.max(16, lane.width - 56),
        cardCharWidth
      );
      lane.displayTitle = laneTitle;
      addLabel(
        `lane-${lane.id}`,
        laneTitle,
        lane.x + 40,
        lane.y + 22,
        'start',
        'n-card-title',
        cardCharWidth
      );
    });
  });
}

/**
 * Formats a model descriptor string.
 * @param {any} coordinator
 * @returns {string}
 */
function formatCoordinatorTitle(coordinator) {
  if (!coordinator) return 'Coordinator';
  const model = coordinator.modelId || 'coordinator';
  const effort = coordinator.effort ? ` \u00B7 ${coordinator.effort}` : '';
  const cleanModel = model
    .replace(/^opus-5-5$/, 'Opus 5.5')
    .replace(/^fable-5-1$/, 'Fable 5.1')
    .replace(/^sonnet-5$/, 'Sonnet 5')
    .replace(/^opus-5$/, 'Opus 5')
    .replace(/^gemini-3\.8-flash.*$/, 'Gemini 3.8 Flash');
  return `${cleanModel}${effort}`;
}

/**
 * Computes team chip text and styling hints based on team mandate and lanes.
 * @param {any} team
 * @param {any[]} teamLanes
 * @returns {{ text: string, tone: 'accent'|'teal'|'neutral', bg: string, textFill: string }}
 */
function computeTeamChip(team, teamLanes) {
  const id = String(team.id || '').toLowerCase();
  const name = String(team.name || '').toLowerCase();
  if (id === 'integration' || name === 'integration') {
    return {
      text: 'ALWAYS LAST',
      tone: 'accent',
      bg: 'var(--accent-soft)',
      textFill: 'var(--on-accent-soft)',
    };
  }
  const isReadOnly =
    teamLanes.length > 0 &&
    teamLanes.every(
      (l) => l.readOnly || l.role === 'critic' || l.role === 'researcher'
    );
  if (isReadOnly) {
    return {
      text: 'READ ONLY',
      tone: 'teal',
      bg: 'var(--teal-soft)',
      textFill: 'var(--teal)',
    };
  }
  const count = teamLanes.length;
  const text = count === 1 ? '1 WRITER' : `${count} WRITERS`;
  return {
    text,
    tone: 'accent',
    bg: 'var(--accent-soft)',
    textFill: 'var(--on-accent-soft)',
  };
}

/**
 * Formats team review policy text.
 * @param {any} team
 * @returns {string}
 */
function formatTeamReview(team) {
  if (!team.review) {
    return 'team review: none';
  }
  const model = team.review.modelId || 'pending';
  const effort = team.review.effort ? ` \u00B7 ${team.review.effort}` : '';
  return `team review: ${model}${effort}`;
}

function teamDisplayName(team) {
  return (team && (team.name || team.id)) || 'Team';
}

function edgeTitle(kind, from, to) {
  return `${kind}: ${from} to ${to}`;
}

/**
 * Computes SVG geometry and element positions from a layout.
 * Pure function: drives both rendering and plain Node geometric assertions.
 *
 * @param {any} layout
 * @param {{ width?: number, stacked?: boolean }} [options]
 * @returns {{
 *   viewBox: { x: number, y: number, width: number, height: number, string: string },
 *   orchestrator: any,
 *   teams: any[],
 *   lanes: any[],
 *   edges: any[],
 *   labels: any[]
 * }}
 */
export function layoutChart(layout, options = {}) {
  const rawTeams = Array.isArray(layout && layout.teams) ? layout.teams : [];
  const rawLanes = Array.isArray(layout && layout.lanes) ? layout.lanes : [];
  const coordinator = (layout && layout.coordinator) || { modelId: 'opus-5-5', effort: 'high' };

  const isStacked = Boolean(
    options.stacked || (options.width && options.width < 700)
  );

  const labels = [];

  function addLabel(id, text, x, y, textAnchor = 'start', className = 'n-edge') {
    const bbox = estimateBBox(text, x, y, textAnchor);
    const labelObj = {
      id,
      text,
      x,
      y,
      textAnchor,
      className,
      bbox,
      width: bbox.width,
      height: bbox.height,
    };
    labels.push(labelObj);
    return labelObj;
  }

  if (isStacked) {
    // Stacked mode: below 700px width (e.g. 375px phone)
    const svgWidth = options.width || 375;
    const marginX = 16;
    const contentWidth = Math.max(120, svgWidth - 2 * marginX);

    const orch = {
      x: marginX,
      y: 20,
      width: contentWidth,
      height: 88,
      eyebrow: 'CORE ORCHESTRATOR',
      title: formatCoordinatorTitle(coordinator),
      subtitle: 'launches, reads results, writes no code',
    };

    let currentY = orch.y + orch.height + 48;
    const computedTeams = [];
    const computedLanes = [];

    rawTeams.forEach((t) => {
      const memberSet = new Set(t.members || []);
      const memberLanes = (t.members || [])
        .map((id) => rawLanes.find((l) => l.id === id))
        .filter(Boolean);
      const extraLanes = rawLanes.filter(
        (l) => l.teamId === t.id && !memberSet.has(l.id)
      );
      const teamLanes = [...memberLanes, ...extraLanes];

      const laneCount = teamLanes.length;
      const cardsHeight = laneCount > 0 ? laneCount * 58 + (laneCount - 1) * 12 : 48;
      const teamHeight = 72 + cardsHeight + 16;

      const chip = computeTeamChip(t, teamLanes);
      const dotTone = chip.tone === 'teal' ? 'teal' : 'accent';

      const computedTeam = {
        ...t,
        x: marginX,
        y: currentY,
        width: contentWidth,
        height: teamHeight,
        chipText: chip.text,
        chipTone: chip.tone,
        chipBg: chip.bg,
        chipTextFill: chip.textFill,
        dotTone,
        reviewText: formatTeamReview(t),
        lanes: [],
      };

      teamLanes.forEach((l, j) => {
        const laneObj = {
          ...l,
          x: marginX + 12,
          y: currentY + 72 + j * 70,
          width: Math.max(MIN_GEOMETRY_WIDTH, contentWidth - 24),
          height: 58,
          meta: `${l.modelId || 'none'}${l.effort ? ` \u00B7 ${l.effort}` : ''} \u00B7 ${l.role || 'writer'}`,
        };
        computedTeam.lanes.push(laneObj);
        computedLanes.push(laneObj);
      });

      computedTeams.push(computedTeam);
      currentY += teamHeight + 48;
    });

    addNodeLabels(computedTeams, addLabel);

    const edges = [];

    // Launch edges run only to teams without prerequisites.
    const launchTeams = computedTeams.filter(
      (team) => !Array.isArray(team.dependsOn) || team.dependsOn.length === 0
    );
    const startX = Math.round(orch.x + orch.width / 2);
    const startY = orch.y + orch.height;
    launchTeams.forEach((team, index) => {
      edges.push({
        id: `launch-${team.id}`,
        kind: 'launch',
        d: `M ${startX},${startY} V ${team.y}`,
        marker: 'url(#ar-slate)',
        stroke: 'var(--border-strong)',
        strokeWidth: 1.6,
        title: edgeTitle('launch', 'Orchestrator', teamDisplayName(team)),
        ...(index === 0
          ? {
              label: addLabel(
                'lbl-launch',
                'launches root teams',
                24,
                startY + 24,
                'start',
                'n-edge'
              ),
            }
          : {}),
      });
    });

    // Hands-to edges
    computedTeams.forEach((teamA) => {
      (teamA.handsTo || []).forEach((targetId) => {
        const teamB = computedTeams.find((t) => t.id === targetId);
        if (teamB) {
          const edgeY = Math.round((teamA.y + teamA.height + teamB.y) / 2);
          edges.push({
            id: `hands-${teamA.id}-${teamB.id}`,
            kind: 'hands-to',
            d: `M ${teamA.x + 20},${teamA.y + teamA.height} V ${teamB.y}`,
            marker: 'url(#ar-teal)',
            stroke: 'var(--teal)',
            dash: '6 4',
            strokeWidth: 1.8,
            title: edgeTitle(
              'hands-to',
              teamDisplayName(teamA),
              teamDisplayName(teamB)
            ),
            label: addLabel(
              `lbl-hands-${teamA.id}`,
              'hands over',
              teamA.x + 26,
              edgeY - 6,
              'start',
              'n-edge-teal'
            ),
          });
        }
      });
    });

    // Depends-on edges
    computedTeams.forEach((teamD) => {
      (teamD.dependsOn || []).forEach((prereqId) => {
        const teamP = computedTeams.find((t) => t.id === prereqId);
        if (teamP) {
          const edgeY = Math.round((teamP.y + teamP.height + teamD.y) / 2);
          edges.push({
            id: `depends-${teamP.id}-${teamD.id}`,
            kind: 'depends-on',
            d: `M ${teamP.x + teamP.width - 20},${teamP.y + teamP.height} V ${teamD.y}`,
            marker: 'url(#ar-accent)',
            stroke: 'var(--accent)',
            dash: '2 4',
            strokeWidth: 1.9,
            title: edgeTitle(
              'depends-on',
              teamDisplayName(teamP),
              teamDisplayName(teamD)
            ),
            label: addLabel(
              `lbl-dep-${teamD.id}`,
              'depends on',
              teamP.x + teamP.width - 90,
              edgeY - 6,
              'start',
              'n-edge-accent'
            ),
          });
        }
      });
    });

    // Loop edge
    const loopTeam =
      computedTeams.find(
        (t) =>
          t.loop &&
          (t.loop.maxRounds > 1 || (t.loop.stopOn && t.loop.stopOn.trim().length > 0))
      ) || (computedTeams.length > 0 ? computedTeams[computedTeams.length - 1] : null);

    if (loopTeam && loopTeam.loop) {
      const outerX = svgWidth - 10;
      const startY = loopTeam.y + Math.round(loopTeam.height / 2);
      edges.push({
        id: 'loop-back',
        kind: 'loop',
        d: `M ${loopTeam.x + loopTeam.width},${startY} C ${outerX},${startY} ${outerX},${orch.y + 40} ${orch.x + orch.width},${orch.y + 40}`,
        marker: 'url(#ar-accent)',
        stroke: 'var(--accent)',
        dash: '8 3',
        strokeWidth: 1.9,
        title: edgeTitle('loop', teamDisplayName(loopTeam), 'Orchestrator'),
        label: addLabel(
          'lbl-loop',
          'loops back',
          svgWidth - 24,
          orch.y + orch.height + 24,
          'end',
          'n-edge-accent'
        ),
      });
    }

    const svgHeight = currentY + 20;
    const viewBox = {
      x: 0,
      y: 0,
      width: svgWidth,
      height: svgHeight,
      string: `0 0 ${svgWidth} ${svgHeight}`,
    };

    return {
      viewBox,
      orchestrator: orch,
      teams: computedTeams,
      lanes: computedLanes,
      edges,
      labels,
    };
  }

  // Desktop mode: horizontal row of worker teams, integration team below
  const integrationTeam = rawTeams.find(
    (t) =>
      t.id === 'integration' || String(t.name || '').toLowerCase() === 'integration'
  );
  let workerTeams = rawTeams.filter((t) => t !== integrationTeam);
  if (workerTeams.length === 0 && integrationTeam) {
    workerTeams = [integrationTeam];
  }

  const teamWidth = 340;
  const teamGap = 56;
  const marginX = 24;
  const workerTotalWidth =
    workerTeams.length * teamWidth + Math.max(0, workerTeams.length - 1) * teamGap;

  const hasLoop = rawTeams.some(
    (t) =>
      t.loop &&
      (t.loop.maxRounds > 1 || (t.loop.stopOn && t.loop.stopOn.trim().length > 0))
  );
  const loopChannel = hasLoop ? 160 : 40;

  const svgWidth = Math.max(
    marginX + workerTotalWidth + loopChannel,
    options.width || 920
  );

  const workerAreaCenter = marginX + Math.round(workerTotalWidth / 2);
  const orchWidth = 340;
  const orchHeight = 88;
  const orchX = Math.max(marginX, Math.round(workerAreaCenter - orchWidth / 2));
  const orchY = 40;

  const orch = {
    x: orchX,
    y: orchY,
    width: orchWidth,
    height: orchHeight,
    eyebrow: 'CORE ORCHESTRATOR',
    title: formatCoordinatorTitle(coordinator),
    subtitle: 'launches, reads results, writes no code',
  };

  const launchBranchY = orchY + orchHeight + 38; // 166
  const workerTopY = launchBranchY + 32; // 198

  const computedTeams = [];
  const computedLanes = [];

  workerTeams.forEach((t, i) => {
    const memberSet = new Set(t.members || []);
    const memberLanes = (t.members || [])
      .map((id) => rawLanes.find((l) => l.id === id))
      .filter(Boolean);
    const extraLanes = rawLanes.filter(
      (l) => l.teamId === t.id && !memberSet.has(l.id)
    );
    const teamLanes = [...memberLanes, ...extraLanes];

    const laneCount = teamLanes.length;
    const cardsHeight = laneCount > 0 ? laneCount * 58 + (laneCount - 1) * 12 : 48;
    const teamHeight = 72 + cardsHeight + 16;

    const teamX = marginX + i * (teamWidth + teamGap);
    const chip = computeTeamChip(t, teamLanes);
    const dotTone = chip.tone === 'teal' ? 'teal' : 'accent';

    const computedTeam = {
      ...t,
      x: teamX,
      y: workerTopY,
      width: teamWidth,
      height: teamHeight,
      chipText: chip.text,
      chipTone: chip.tone,
      chipBg: chip.bg,
      chipTextFill: chip.textFill,
      dotTone,
      reviewText: formatTeamReview(t),
      lanes: [],
    };

    teamLanes.forEach((l, j) => {
      const laneObj = {
        ...l,
        x: teamX + 16,
        y: workerTopY + 72 + j * 70,
        width: Math.max(MIN_GEOMETRY_WIDTH, teamWidth - 32),
        height: 58,
        meta: `${l.modelId || 'none'}${l.effort ? ` \u00B7 ${l.effort}` : ''} \u00B7 ${l.role || 'writer'}`,
      };
      computedTeam.lanes.push(laneObj);
      computedLanes.push(laneObj);
    });

    computedTeams.push(computedTeam);
  });

  let maxWorkerBottom = Math.max(
    ...computedTeams.map((t) => t.y + t.height),
    workerTopY + 200
  );

  let computedIntegration = null;
  if (integrationTeam && integrationTeam !== workerTeams[0]) {
    const memberSet = new Set(integrationTeam.members || []);
    const memberLanes = (integrationTeam.members || [])
      .map((id) => rawLanes.find((l) => l.id === id))
      .filter(Boolean);
    const extraLanes = rawLanes.filter(
      (l) => l.teamId === integrationTeam.id && !memberSet.has(l.id)
    );
    const teamLanes = [...memberLanes, ...extraLanes];

    const laneCount = teamLanes.length;
    const cardsHeight = laneCount > 0 ? laneCount * 58 + (laneCount - 1) * 12 : 48;
    const teamHeight = 72 + cardsHeight + 16;

    const depGap = 64;
    const intY = maxWorkerBottom + depGap;
    const intWidth = Math.max(
      MIN_GEOMETRY_WIDTH,
      Math.min(teamWidth + 60, workerTotalWidth)
    );
    const intX = marginX + Math.round((workerTotalWidth - intWidth) / 2);

    const chip = computeTeamChip(integrationTeam, teamLanes);

    computedIntegration = {
      ...integrationTeam,
      x: intX,
      y: intY,
      width: intWidth,
      height: teamHeight,
      chipText: chip.text,
      chipTone: chip.tone,
      chipBg: chip.bg,
      chipTextFill: chip.textFill,
      dotTone: 'accent',
      reviewText: formatTeamReview(integrationTeam),
      lanes: [],
    };

    teamLanes.forEach((l, j) => {
      const laneObj = {
        ...l,
        x: intX + 16,
        y: intY + 72 + j * 70,
        width: Math.max(MIN_GEOMETRY_WIDTH, intWidth - 32),
        height: 58,
        meta: `${l.modelId || 'none'}${l.effort ? ` \u00B7 ${l.effort}` : ''} \u00B7 ${l.role || 'writer'}`,
      };
      computedIntegration.lanes.push(laneObj);
      computedLanes.push(laneObj);
    });

    computedTeams.push(computedIntegration);
  }

  addNodeLabels(computedTeams, addLabel);

  const edges = [];

  // 1. Launch edges from Orchestrator to every root team
  const ox = Math.round(orch.x + orch.width / 2);
  const oy = orch.y + orch.height;
  const launchTeams = computedTeams.filter(
    (team) => !Array.isArray(team.dependsOn) || team.dependsOn.length === 0
  );
  launchTeams.forEach((compT, i) => {
    const tx = Math.round(compT.x + compT.width / 2);
    edges.push({
      id: `launch-${compT.id}`,
      kind: 'launch',
      d: `M ${ox},${oy} V ${launchBranchY} H ${tx} V ${compT.y}`,
      marker: 'url(#ar-slate)',
      stroke: 'var(--border-strong)',
      strokeWidth: 1.6,
      title: edgeTitle('launch', 'Orchestrator', teamDisplayName(compT)),
    });
  });

  if (edges.length > 0) {
    const launchLabelX = ox + 36;
    const launchLabelY = launchBranchY - 8;
    edges[0].label = addLabel(
      'lbl-launch',
      'launches root teams',
      launchLabelX,
      launchLabelY,
      'start',
      'n-edge'
    );
  }

  // 2. Hands-to edges
  computedTeams.forEach((teamA) => {
    (teamA.handsTo || []).forEach((targetId) => {
      const teamB = computedTeams.find((t) => t.id === targetId);
      if (teamB && teamB.x > teamA.x) {
        const fromX = teamA.x + teamA.width;
        const toX = teamB.x;
        const edgeY = Math.min(teamA.y + 90, teamB.y + 90);
        const midX = Math.round((fromX + toX) / 2);
        edges.push({
          id: `hands-${teamA.id}-${teamB.id}`,
          kind: 'hands-to',
          d: `M ${fromX},${edgeY} H ${toX}`,
          marker: 'url(#ar-teal)',
          stroke: 'var(--teal)',
          dash: '6 4',
          strokeWidth: 1.8,
          title: edgeTitle(
            'hands-to',
            teamDisplayName(teamA),
            teamDisplayName(teamB)
          ),
          label: addLabel(
            `lbl-hands-${teamA.id}`,
            'findings',
            midX,
            edgeY - 10,
            'middle',
            'n-edge-teal'
          ),
        });
      }
    });
  });

  // 3. Depends-on edges
  computedTeams.forEach((teamD) => {
    const prereqIds = teamD.dependsOn || [];
    if (prereqIds.length === 0) return;

    let hasBusLabel = false;
    prereqIds.forEach((prereqId, idx) => {
      const prereqTeam = computedTeams.find((t) => t.id === prereqId);
      if (prereqTeam) {
        if (teamD.y > prereqTeam.y + prereqTeam.height - 20) {
          // teamD is below prereqTeam (e.g. integration below worker)
          const fromX = Math.round(prereqTeam.x + prereqTeam.width / 2);
          const fromY = prereqTeam.y + prereqTeam.height;
          const toX = Math.round(teamD.x + teamD.width / 2);
          const toY = teamD.y;
          const busY = teamD.y - 28;
          const edgeObj = {
            id: `depends-${prereqTeam.id}-${teamD.id}`,
            kind: 'depends-on',
            d:
              Math.abs(fromX - toX) < 4
                ? `M ${fromX},${fromY} V ${toY}`
                : `M ${fromX},${fromY} V ${busY} H ${toX} V ${toY}`,
            marker: 'url(#ar-accent)',
            stroke: 'var(--accent)',
            dash: '2 4',
            strokeWidth: 1.9,
            title: edgeTitle(
              'depends-on',
              teamDisplayName(prereqTeam),
              teamDisplayName(teamD)
            ),
          };
          if (!hasBusLabel) {
            hasBusLabel = true;
            const depText =
              prereqIds.length > 1
                ? 'integration depends on both'
                : `depends on ${prereqTeam.name || prereqTeam.id}`;
            edgeObj.label = addLabel(
              `lbl-dep-${teamD.id}`,
              depText,
              teamD.x + 24,
              busY - 10,
              'start',
              'n-edge-accent'
            );
          }
          edges.push(edgeObj);
        } else if (teamD.x > prereqTeam.x) {
          // teamD is in the same row to the right
          const fromX = prereqTeam.x + prereqTeam.width;
          const toX = teamD.x;
          const edgeY = Math.min(prereqTeam.y + 160, teamD.y + 160);
          const midX = Math.round((fromX + toX) / 2);
          edges.push({
            id: `depends-${prereqTeam.id}-${teamD.id}`,
            kind: 'depends-on',
            d: `M ${fromX},${edgeY} H ${toX}`,
            marker: 'url(#ar-accent)',
            stroke: 'var(--accent)',
            dash: '2 4',
            strokeWidth: 1.9,
            title: edgeTitle(
              'depends-on',
              teamDisplayName(prereqTeam),
              teamDisplayName(teamD)
            ),
            label: addLabel(
              `lbl-dep-${prereqTeam.id}-${teamD.id}`,
              'depends on',
              midX,
              edgeY - 10,
              'middle',
              'n-edge-accent'
            ),
          });
        }
      }
    });
  });

  // 4. Loop edge back to orchestrator
  const loopTeam =
    computedTeams.find(
      (t) =>
        t.loop &&
        (t.loop.maxRounds > 1 || (t.loop.stopOn && t.loop.stopOn.trim().length > 0))
    ) || computedIntegration || computedTeams[computedTeams.length - 1];

  if (loopTeam) {
    const fromX = loopTeam.x + loopTeam.width;
    const fromY = loopTeam.y + Math.min(84, Math.round(loopTeam.height / 2));
    const outerX = svgWidth - 36;
    const loopTopY = orchY + 36;
    const orchRightX = orchX + orchWidth;

    edges.push({
      id: 'loop-back',
      kind: 'loop',
      d: `M ${fromX},${fromY} C ${outerX},${fromY} ${outerX},${loopTopY} ${orchRightX},${loopTopY}`,
      marker: 'url(#ar-accent)',
      stroke: 'var(--accent)',
      dash: '8 3',
      strokeWidth: 1.9,
      title: edgeTitle('loop', teamDisplayName(loopTeam), 'Orchestrator'),
    });

    const midLoopX = Math.round((orchRightX + outerX) / 2);
    const stopText =
      (loopTeam.loop && loopTeam.loop.stopOn) ||
      'until the landing review returns PASS';
    const rounds = (loopTeam.loop && loopTeam.loop.maxRounds) || 3;

    addLabel(
      'lbl-loop-main',
      `loops back ${stopText}`,
      midLoopX,
      loopTopY - 12,
      'middle',
      'n-edge-accent'
    );
    addLabel(
      'lbl-loop-sub',
      `up to ${rounds} rounds`,
      midLoopX,
      loopTopY + 22,
      'middle',
      'n-sub'
    );
  }

  const contentBottom = computedIntegration
    ? computedIntegration.y + computedIntegration.height
    : maxWorkerBottom;
  const svgHeight = contentBottom + 40;

  const viewBox = {
    x: 0,
    y: 0,
    width: svgWidth,
    height: svgHeight,
    string: `0 0 ${svgWidth} ${svgHeight}`,
  };

  return {
    viewBox,
    orchestrator: orch,
    teams: computedTeams,
    lanes: computedLanes,
    edges,
    labels,
  };
}

/**
 * Creates an SVG element using createElementNS if available, falling back to createElement.
 * @param {Document|any} doc
 * @param {string} tag
 * @returns {any}
 */
function createSvgElement(doc, tag) {
  if (typeof doc.createElementNS === 'function') {
    return doc.createElementNS('http://www.w3.org/2000/svg', tag);
  }
  return doc.createElement(tag);
}

/**
 * Default JSON fetcher using native fetch.
 * @param {string} url
 * @returns {Promise<any>}
 */
async function defaultFetchJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not json
  }
  if (!res.ok) {
    const msg = (data && data.error) || `HTTP ${res.status}`;
    const err = new Error(msg);
    // @ts-ignore
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Mounts the team chart component into container.
 *
 * @param {HTMLElement|any} container
 * @param {{
 *   getLayout: () => any,
 *   onLayoutChange?: (nextLayout: any) => void,
 *   fetchJson?: (url: string) => Promise<any>,
 *   getRunTreePath?: () => string,
 *   runTreePath?: string,
 *   width?: number
 * }} deps
 * @returns {{
 *   update: (layout?: any) => void,
 *   setMode: (mode: 'planned'|'live') => Promise<void>,
 *   destroy: () => void,
 *   getMode: () => 'planned'|'live'
 * }}
 */
export function mountTeamChart(container, deps) {
  if (!container) {
    throw new Error('container element is required');
  }
  if (!deps || typeof deps.getLayout !== 'function') {
    throw new Error('deps.getLayout function is required');
  }

  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) {
    throw new Error('document is required to mount team chart');
  }
  const view = doc.defaultView || globalThis;

  const instanceId = ++nextChartInstanceId;
  const elementId = (baseId) => `${baseId}-${instanceId}`;
  const markerReference = (reference) =>
    String(reference || '').replace(
      /^url\(#([^)]*)\)$/,
      (_match, baseId) => `url(#${elementId(baseId)})`
    );
  const fetchJson = deps.fetchJson || defaultFetchJson;
  const onLayoutChange = deps.onLayoutChange || (() => {});

  let currentMode = 'planned';
  let isDestroyed = false;
  let activeMenu = null;
  let activeMenuCard = null;
  let pendingFocusLaneId = null;
  let liveRequestCounter = 0;
  let resizeObserver = null;
  let resizeListener = null;
  let resizeTimer = null;
  const liveStateMap = new Map();

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  clearElement(container);
  if (container.classList) {
    container.classList.add('lp-team-chart');
  } else {
    container.className = `${container.className || ''} lp-team-chart`.trim();
  }

  const scrollWrap = doc.createElement('div');
  scrollWrap.className = 'lp-team-chart__scroll';
  container.appendChild(scrollWrap);

  const scrollHint = doc.createElement('p');
  scrollHint.className = 'lp-team-chart__scroll-hint';
  scrollHint.textContent = 'Scroll the chart sideways to see all teams and the loop.';
  container.appendChild(scrollHint);

  const liveRegion = doc.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('role', 'status');
  container.appendChild(liveRegion);

  // Build Legend
  const legend = doc.createElement('div');
  legend.className = 'lp-team-chart__legend';
  container.appendChild(legend);

  const legendItems = [
    {
      stroke: 'var(--border-strong)',
      dash: '',
      title: 'Launches.',
      desc: 'The orchestrator starts every team in one message.',
    },
    {
      stroke: 'var(--teal)',
      dash: '6 4',
      title: 'Hands over.',
      desc: 'Output of one team is input to another, no blocking.',
    },
    {
      stroke: 'var(--accent)',
      dash: '2 4',
      title: 'Depends on.',
      desc: 'This team cannot start until that one lands.',
    },
    {
      stroke: 'var(--accent)',
      dash: '8 3',
      marker: 'legend-loop-arrow',
      title: 'Loops back.',
      desc: 'A failed review returns to the orchestrator for another round.',
    },
  ];

  legendItems.forEach((item) => {
    const itemEl = doc.createElement('div');
    itemEl.className = 'lp-team-chart__legend-item';

    const swatchSvg = createSvgElement(doc, 'svg');
    swatchSvg.setAttribute('class', 'lp-team-chart__legend-swatch');
    swatchSvg.setAttribute('viewBox', '0 0 34 10');
    swatchSvg.setAttribute('aria-hidden', 'true');

    const line = createSvgElement(doc, 'line');
    line.setAttribute('x1', '0');
    line.setAttribute('y1', '5');
    line.setAttribute('x2', '34');
    line.setAttribute('y2', '5');
    line.setAttribute('stroke', item.stroke);
    line.setAttribute('stroke-width', '2');
    if (item.dash) line.setAttribute('stroke-dasharray', item.dash);
    if (item.marker) {
      const swatchDefs = createSvgElement(doc, 'defs');
      const marker = createSvgElement(doc, 'marker');
      const markerId = elementId(item.marker);
      marker.setAttribute('id', markerId);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '9');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '5');
      marker.setAttribute('markerHeight', '5');
      marker.setAttribute('orient', 'auto');
      const markerPath = createSvgElement(doc, 'path');
      markerPath.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      markerPath.setAttribute('fill', item.stroke);
      marker.appendChild(markerPath);
      swatchDefs.appendChild(marker);
      swatchSvg.appendChild(swatchDefs);
      line.setAttribute('marker-end', `url(#${markerId})`);
    }
    swatchSvg.appendChild(line);

    const descEl = doc.createElement('div');
    const strong = doc.createElement('strong');
    strong.textContent = item.title;
    const span = doc.createElement('span');
    span.textContent = ` ${item.desc}`;
    descEl.appendChild(strong);
    descEl.appendChild(span);

    itemEl.appendChild(swatchSvg);
    itemEl.appendChild(descEl);
    legend.appendChild(itemEl);
  });

  function closeMenu() {
    if (activeMenu) {
      if (activeMenu.parentNode) activeMenu.parentNode.removeChild(activeMenu);
      activeMenu = null;
    }
    if (activeMenuCard) {
      if (activeMenuCard.getAttribute('aria-haspopup') !== null) {
        activeMenuCard.setAttribute('aria-expanded', 'false');
      }
      if (typeof activeMenuCard.focus === 'function') activeMenuCard.focus();
      activeMenuCard = null;
    }
  }

  function handleMove(laneId, targetTeamId) {
    if (currentMode === 'live') return;
    closeMenu();
    const currentLayout = deps.getLayout();
    const nextLayout = moveLane(currentLayout, laneId, targetTeamId);
    if (nextLayout !== currentLayout) {
      const movedLane = (currentLayout.lanes || []).find((lane) => lane.id === laneId);
      const targetTeam = (currentLayout.teams || []).find((team) => team.id === targetTeamId);
      pendingFocusLaneId = laneId;
      liveRegion.textContent = `Moved ${(movedLane && movedLane.title) || laneId} to ${(targetTeam && (targetTeam.name || targetTeam.id)) || targetTeamId}`;
      onLayoutChange(nextLayout);
    }
  }

  function openMoveMenu(cardElement, laneId, currentTeamId) {
    if (currentMode === 'live') return;
    closeMenu();
    activeMenuCard = cardElement;

    const layout = deps.getLayout();
    const otherTeams = (layout.teams || []).filter((t) => t.id !== currentTeamId);
    if (otherTeams.length === 0) {
      activeMenuCard = null;
      liveRegion.textContent = 'There is no other team to move to.';
      return;
    }

    const menu = doc.createElement('div');
    menu.className = 'lp-team-chart__menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', `Move lane ${laneId} to team`);

    const title = doc.createElement('div');
    title.className = 'lp-team-chart__menu-title';
    title.textContent = `Move Lane ${laneId} to:`;
    menu.appendChild(title);

    const buttons = [];
    otherTeams.forEach((t) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'lp-team-chart__menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('data-target-team', t.id);
      btn.textContent = `Move to ${t.name}`;
      btn.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        handleMove(laneId, t.id);
      });
      menu.appendChild(btn);
      buttons.push(btn);
    });

    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'lp-team-chart__menu-cancel';
    cancelBtn.setAttribute('role', 'menuitem');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
    });
    menu.appendChild(cancelBtn);
    buttons.push(cancelBtn);

    menu.addEventListener('keydown', (e) => {
      if (!e) return;
      if (e.key === 'Escape') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        closeMenu();
      } else if (e.key === 'ArrowDown') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const idx = buttons.indexOf(doc.activeElement);
        const next = buttons[(idx + 1) % buttons.length];
        if (next && typeof next.focus === 'function') next.focus();
      } else if (e.key === 'ArrowUp') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const idx = buttons.indexOf(doc.activeElement);
        const prev = buttons[(idx - 1 + buttons.length) % buttons.length];
        if (prev && typeof prev.focus === 'function') prev.focus();
      }
    });

    container.appendChild(menu);
    activeMenu = menu;
    if (activeMenuCard.getAttribute('aria-haspopup') !== null) {
      activeMenuCard.setAttribute('aria-expanded', 'true');
    }
    if (buttons[0] && typeof buttons[0].focus === 'function') {
      buttons[0].focus();
    }
  }

  function renderChart(renderLayout) {
    clearElement(scrollWrap);

    const layout = renderLayout || deps.getLayout();
    const containerWidth =
      deps.width ||
      (container.getBoundingClientRect && container.getBoundingClientRect().width) ||
      (container.clientWidth > 0 ? container.clientWidth : 0);

    const isStacked = containerWidth > 0 && containerWidth < 700;
    if (isStacked) {
      if (container.classList) container.classList.add('lp-team-chart--stacked');
    } else {
      if (container.classList) container.classList.remove('lp-team-chart--stacked');
    }

    const geom = layoutChart(layout, {
      width: containerWidth || undefined,
      stacked: isStacked,
    });

    const svg = createSvgElement(doc, 'svg');
    svg.setAttribute('class', 'lp-team-chart__svg');
    svg.setAttribute('viewBox', geom.viewBox.string);
    svg.setAttribute('role', 'group');
    svg.setAttribute(
      'aria-labelledby',
      `${elementId('chart-title')} ${elementId('chart-desc')}`
    );

    const titleEl = createSvgElement(doc, 'title');
    titleEl.setAttribute('id', elementId('chart-title'));
    titleEl.textContent = layout.title || 'Lane Planner Team Chart';
    svg.appendChild(titleEl);

    const descEl = createSvgElement(doc, 'desc');
    descEl.setAttribute('id', elementId('chart-desc'));
    descEl.textContent =
      'Chart illustrating orchestrator node, teams, lane cards, and launch, handoff, dependency, and loop relationships.';
    svg.appendChild(descEl);

    // Defs with markers
    const defs = createSvgElement(doc, 'defs');
    const markers = [
      { id: 'ar-slate', fill: 'var(--border-strong)' },
      { id: 'ar-teal', fill: 'var(--teal)' },
      { id: 'ar-accent', fill: 'var(--accent)' },
    ];
    markers.forEach((m) => {
      const marker = createSvgElement(doc, 'marker');
      marker.setAttribute('id', elementId(m.id));
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '9');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '6');
      marker.setAttribute('markerHeight', '6');
      marker.setAttribute('orient', 'auto-start-reverse');
      const p = createSvgElement(doc, 'path');
      p.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      p.setAttribute('fill', m.fill);
      marker.appendChild(p);
      defs.appendChild(marker);
    });
    svg.appendChild(defs);

    // Edges layer
    const edgesGroup = createSvgElement(doc, 'g');
    edgesGroup.setAttribute('class', 'lp-team-chart__edges');
    geom.edges.forEach((edge) => {
      if (edge.d) {
        const path = createSvgElement(doc, 'path');
        path.setAttribute('class', 'lp-team-chart__edge');
        path.setAttribute('data-edge-kind', edge.kind);
        path.setAttribute('d', edge.d);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', edge.stroke);
        path.setAttribute('stroke-width', String(edge.strokeWidth || 1.8));
        if (edge.dash) path.setAttribute('stroke-dasharray', edge.dash);
        if (edge.marker) {
          path.setAttribute('marker-end', markerReference(edge.marker));
        }
        if (edge.title) {
          const edgeTitleEl = createSvgElement(doc, 'title');
          edgeTitleEl.textContent = edge.title;
          path.appendChild(edgeTitleEl);
        }
        edgesGroup.appendChild(path);
      }
      if (edge.label) {
        const txt = createSvgElement(doc, 'text');
        txt.setAttribute('class', edge.label.className || 'n-edge');
        txt.setAttribute('x', String(edge.label.x));
        txt.setAttribute('y', String(edge.label.y));
        if (edge.label.textAnchor) {
          txt.setAttribute('text-anchor', edge.label.textAnchor);
        }
        txt.textContent = edge.label.text;
        edgesGroup.appendChild(txt);
      }
    });
    svg.appendChild(edgesGroup);

    // Orchestrator node
    const orch = geom.orchestrator;
    const orchGroup = createSvgElement(doc, 'g');
    orchGroup.setAttribute('class', 'lp-orchestrator-node');

    const orchBg = createSvgElement(doc, 'rect');
    orchBg.setAttribute('class', 'lp-orchestrator-node__bg');
    orchBg.setAttribute('x', String(orch.x));
    orchBg.setAttribute('y', String(orch.y));
    orchBg.setAttribute('width', String(orch.width));
    orchBg.setAttribute('height', String(orch.height));
    orchBg.setAttribute('rx', '13');
    orchGroup.appendChild(orchBg);

    const orchBar = createSvgElement(doc, 'rect');
    orchBar.setAttribute('class', 'lp-orchestrator-node__bar');
    orchBar.setAttribute('x', String(orch.x));
    orchBar.setAttribute('y', String(orch.y));
    orchBar.setAttribute('width', String(orch.width));
    orchBar.setAttribute('height', '4');
    orchBar.setAttribute('rx', '2');
    orchGroup.appendChild(orchBar);

    const orchEyebrow = createSvgElement(doc, 'text');
    orchEyebrow.setAttribute('class', 'n-eyebrow');
    orchEyebrow.setAttribute('x', String(orch.x + 20));
    orchEyebrow.setAttribute('y', String(orch.y + 26));
    orchEyebrow.textContent = orch.eyebrow;
    orchGroup.appendChild(orchEyebrow);

    const orchTitle = createSvgElement(doc, 'text');
    orchTitle.setAttribute('class', 'n-big');
    orchTitle.setAttribute('x', String(orch.x + 20));
    orchTitle.setAttribute('y', String(orch.y + 50));
    orchTitle.textContent = orch.title;
    orchGroup.appendChild(orchTitle);

    const orchSub = createSvgElement(doc, 'text');
    orchSub.setAttribute('class', 'n-sub');
    orchSub.setAttribute('x', String(orch.x + 20));
    orchSub.setAttribute('y', String(orch.y + 72));
    orchSub.textContent = orch.subtitle;
    orchGroup.appendChild(orchSub);

    svg.appendChild(orchGroup);

    // Teams layer
    const teamsGroup = createSvgElement(doc, 'g');
    teamsGroup.setAttribute('class', 'lp-team-chart__teams');

    geom.teams.forEach((t) => {
      const teamG = createSvgElement(doc, 'g');
      teamG.setAttribute('class', 'lp-team-group');
      teamG.setAttribute('data-team-id', t.id);

      const teamBg = createSvgElement(doc, 'rect');
      teamBg.setAttribute('class', 'lp-team-group__bg');
      teamBg.setAttribute('x', String(t.x));
      teamBg.setAttribute('y', String(t.y));
      teamBg.setAttribute('width', String(t.width));
      teamBg.setAttribute('height', String(t.height));
      teamBg.setAttribute('rx', '12');
      teamG.appendChild(teamBg);

      const dot = createSvgElement(doc, 'circle');
      dot.setAttribute('class', `lp-team-group__dot lp-team-group__dot--${t.dotTone || 'accent'}`);
      dot.setAttribute('cx', String(t.x + 22));
      dot.setAttribute('cy', String(t.y + 28));
      dot.setAttribute('r', '5');
      teamG.appendChild(dot);

      const titleTxt = createSvgElement(doc, 'text');
      titleTxt.setAttribute('class', 'n-title');
      titleTxt.setAttribute('x', String(t.x + 36));
      titleTxt.setAttribute('y', String(t.y + 33));
      titleTxt.textContent = t.displayName || t.name;
      teamG.appendChild(titleTxt);

      const chipRect = createSvgElement(doc, 'rect');
      chipRect.setAttribute('x', String(t.x + t.width - 96));
      chipRect.setAttribute('y', String(t.y + 18));
      chipRect.setAttribute('width', '84');
      chipRect.setAttribute('height', '19');
      chipRect.setAttribute('rx', '9.5');
      chipRect.setAttribute('fill', t.chipBg);
      teamG.appendChild(chipRect);

      const chipTxt = createSvgElement(doc, 'text');
      chipTxt.setAttribute('class', 'n-chip');
      chipTxt.setAttribute('x', String(t.x + t.width - 54));
      chipTxt.setAttribute('y', String(t.y + 31.5));
      chipTxt.setAttribute('text-anchor', 'middle');
      chipTxt.setAttribute('fill', t.chipTextFill);
      chipTxt.textContent = t.chipText;
      teamG.appendChild(chipTxt);

      const revTxt = createSvgElement(doc, 'text');
      revTxt.setAttribute('class', 'n-sub');
      revTxt.setAttribute('x', String(t.x + 16));
      revTxt.setAttribute('y', String(t.y + 55));
      revTxt.textContent = t.reviewText;
      teamG.appendChild(revTxt);

      // Lane cards
      t.lanes.forEach((lane) => {
        const cardG = createSvgElement(doc, 'g');
        cardG.setAttribute('class', 'lp-lane-card');
        cardG.setAttribute('data-lane-id', lane.id);
        cardG.setAttribute('data-team-id', t.id);

        const cardState =
          currentMode === 'live'
            ? liveStateMap.get(lane.id) || 'unknown'
            : 'planned';
        if (currentMode === 'live') {
          cardG.setAttribute('data-state', cardState);
        } else {
          cardG.removeAttribute('data-state');
        }

        if (currentMode === 'planned') {
          cardG.setAttribute('tabindex', '0');
          cardG.setAttribute('role', 'button');
          cardG.setAttribute('aria-haspopup', 'menu');
          cardG.setAttribute('aria-expanded', 'false');
          cardG.setAttribute(
            'aria-label',
            `Lane ${lane.id}: ${lane.title || 'untitled'} (Team: ${t.name}). Press Enter to move.`
          );

          cardG.addEventListener('keydown', (e) => {
            if (!e) return;
            if (e.key === 'Enter' || e.key === ' ') {
              if (typeof e.preventDefault === 'function') e.preventDefault();
              openMoveMenu(cardG, lane.id, t.id);
            }
          });

          // SVG g elements do not support browser drag events, so moving uses keyboard and click paths.
          cardG.addEventListener('click', () => {
            openMoveMenu(cardG, lane.id, t.id);
          });
        } else {
          cardG.setAttribute('tabindex', '-1');
          cardG.setAttribute('aria-disabled', 'true');
          cardG.setAttribute(
            'aria-label',
            `Lane ${lane.id}: ${lane.title || 'untitled'} (${cardState})`
          );
        }

        const cardBg = createSvgElement(doc, 'rect');
        cardBg.setAttribute('class', 'lp-lane-card__bg');
        cardBg.setAttribute('x', String(lane.x));
        cardBg.setAttribute('y', String(lane.y));
        cardBg.setAttribute('width', String(lane.width));
        cardBg.setAttribute('height', String(lane.height));
        cardBg.setAttribute('rx', '9');
        cardG.appendChild(cardBg);

        const idTxt = createSvgElement(doc, 'text');
        idTxt.setAttribute('class', 'n-lane-id');
        idTxt.setAttribute('fill', 'var(--ink)');
        idTxt.setAttribute('x', String(lane.x + 16));
        idTxt.setAttribute('y', String(lane.y + 22));
        idTxt.textContent = lane.id;
        cardG.appendChild(idTxt);

        const cardTitle = createSvgElement(doc, 'text');
        cardTitle.setAttribute('class', 'n-card-title');
        cardTitle.setAttribute('x', String(lane.x + 40));
        cardTitle.setAttribute('y', String(lane.y + 22));
        cardTitle.textContent = lane.displayTitle || lane.title || 'untitled';
        cardG.appendChild(cardTitle);

        const cardMeta = createSvgElement(doc, 'text');
        cardMeta.setAttribute('class', 'n-card-meta');
        cardMeta.setAttribute('x', String(lane.x + 16));
        cardMeta.setAttribute('y', String(lane.y + 42));
        cardMeta.textContent =
          currentMode === 'live'
            ? `${cardState.toUpperCase()} \u00B7 ${lane.meta}`
            : lane.meta;
        cardG.appendChild(cardMeta);

        teamG.appendChild(cardG);
      });

      teamsGroup.appendChild(teamG);
    });

    svg.appendChild(teamsGroup);
    scrollWrap.appendChild(svg);

    if (pendingFocusLaneId) {
      const laneId = pendingFocusLaneId;
      pendingFocusLaneId = null;
      const movedCard = svg.querySelector(`[data-lane-id="${laneId}"]`);
      if (movedCard && typeof movedCard.focus === 'function') movedCard.focus();
    }
  }

  async function setMode(newMode) {
    if (isDestroyed) return;
    const requestId = ++liveRequestCounter;
    closeMenu();
    currentMode = newMode === 'live' ? 'live' : 'planned';

    if (currentMode === 'live') {
      const layout = deps.getLayout();
      let runPath = '';
      if (typeof deps.getRunTreePath === 'function') {
        const providedPath = deps.getRunTreePath();
        if (typeof providedPath === 'string' && providedPath.trim()) {
          runPath = providedPath;
        }
      }
      if (!runPath && typeof deps.runTreePath === 'string' && deps.runTreePath.trim()) {
        runPath = deps.runTreePath;
      }
      if (!runPath && typeof layout.runTreePath === 'string' && layout.runTreePath.trim()) {
        runPath = layout.runTreePath;
      }

      liveStateMap.clear();

      if (runPath) {
        try {
          const url = `/api/lane-planner/run?path=${encodeURIComponent(runPath)}`;
          const data = await fetchJson(url);
          if (
            isDestroyed ||
            currentMode !== 'live' ||
            requestId !== liveRequestCounter
          ) return;
          if (data && Array.isArray(data.lanes)) {
            data.lanes.forEach((l) => {
              if (l && l.id) {
                const st = String(l.state || '').toLowerCase();
                liveStateMap.set(
                  l.id,
                  KNOWN_STATES.includes(st) ? st : 'unknown'
                );
              }
            });
          }
        } catch {
          // On fetch failure, all cards remain unknown
          if (
            isDestroyed ||
            currentMode !== 'live' ||
            requestId !== liveRequestCounter
          ) return;
        }
      }
    } else {
      liveStateMap.clear();
    }

    renderChart();
  }

  function update(newLayout) {
    if (isDestroyed) return;
    if (activeMenu && activeMenuCard) {
      pendingFocusLaneId = activeMenuCard.getAttribute('data-lane-id');
    }
    closeMenu();
    renderChart(newLayout);
  }

  function scheduleResizeRender() {
    if (resizeTimer !== null) {
      clearResizeTimer(resizeTimer);
    }
    resizeTimer = scheduleResizeTimer(() => {
      resizeTimer = null;
      if (!isDestroyed) update();
    }, 150);
  }

  const scheduleResizeTimer =
    typeof view.setTimeout === 'function'
      ? view.setTimeout.bind(view)
      : globalThis.setTimeout.bind(globalThis);
  const clearResizeTimer =
    typeof view.clearTimeout === 'function'
      ? view.clearTimeout.bind(view)
      : globalThis.clearTimeout.bind(globalThis);

  if (typeof view.ResizeObserver === 'function') {
    resizeObserver = new view.ResizeObserver(scheduleResizeRender);
    resizeObserver.observe(container);
  } else if (typeof view.addEventListener === 'function') {
    resizeListener = scheduleResizeRender;
    view.addEventListener('resize', resizeListener);
  }

  function destroy() {
    isDestroyed = true;
    closeMenu();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (resizeListener && typeof view.removeEventListener === 'function') {
      view.removeEventListener('resize', resizeListener);
      resizeListener = null;
    }
    if (resizeTimer !== null) {
      clearResizeTimer(resizeTimer);
      resizeTimer = null;
    }
    clearElement(container);
  }

  // Initial render
  renderChart();

  return {
    update,
    setMode,
    destroy,
    getMode: () => currentMode,
  };
}
