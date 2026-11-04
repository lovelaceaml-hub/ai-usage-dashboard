// @ts-check
/**
 * Lane Planner write dialog: the lane title gate, the plan markdown and
 * kickoff preview, the target and plan pickers, and the fenced Write API
 * call that writes the plan file and its record tree. Moved verbatim from
 * app.js by the app.js split (docs/PLAN-2026-09-LANE-PLANNER-SPLIT.md).
 *
 * This module is inside the plan's one allowed cycle and must not read
 * another member's binding while it loads, only inside a function.
 */
import { confirmDialog } from './dialogs.js';
import { announce, basenameOf, el } from './util.js';
import { copyText } from './focus.js';
import { MOCK_ENABLED, apiFetch } from './api.js';
import { modelById, state } from './state.js';
import { buildLayout, toApiLayout } from './layout.js';
import { renderAll } from './board.js';
import { writeStatusFor } from './slot.js';
import { isBoardNotEmpty, loadPlanIntoBoard, parsePlanLanes } from './layouts-menu.js';

// ---------------------------------------------------------------------
// Lane title gate (write dialog)
// ---------------------------------------------------------------------

/** Every filled writer or researcher slot needs a non-empty lane title
 * before the record tree script can build lane files for it, otherwise a
 * lane renders as "### Lane N: " and the script silently drops it. Returns
 * a short, human-readable name for the first such slot (in board order:
 * writer column first, then researcher), or null when every filled slot
 * already has a title. Critic slots are exempt: they keep the fixed
 * "Attack this plan" default title (see buildLayout). */
function firstUntitledLaneLabel() {
  for (const role of ['writer', 'researcher']) {
    const roleLabel = role === 'writer' ? 'Writer' : 'Researcher';
    for (const slot of state.slots[role]) {
      if (!slot.assigned) continue;
      if (String(slot.assigned.title || '').trim()) continue;
      const model = modelById(slot.assigned.modelId);
      const modelLabel = model ? model.label : slot.assigned.modelId;
      return `${roleLabel} lane (${modelLabel})`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Write dialog
// ---------------------------------------------------------------------

function initWriteDialog() {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('write-dialog'));
  const openBtn = document.getElementById('open-write-dialog-btn');
  const closeBtn = document.getElementById('close-write-dialog-btn');
  const previewBtn = document.getElementById('write-preview-btn');
  const confirmBtn = document.getElementById('write-confirm-btn');
  const targetSelect = /** @type {HTMLSelectElement} */ (document.getElementById('target-dir-select'));
  const existingField = document.getElementById('existing-plan-field');
  const existingSelect = /** @type {HTMLSelectElement} */ (document.getElementById('existing-plan-select'));
  const statusLine = document.getElementById('write-status-line');
  const previewPre = document.getElementById('write-preview-pre');
  const reportBox = document.getElementById('write-report');
  const resultBox = document.getElementById('write-result');
  const planPathText = document.getElementById('write-result-plan-path');
  const copyPlanPathBtn = document.getElementById('copy-plan-path-btn');
  const overwriteWarning = document.getElementById('write-overwrite-warning');
  const overwriteWarningText = document.getElementById('write-overwrite-warning-text');
  const overwriteAckCheckbox = /** @type {HTMLInputElement} */ (document.getElementById('write-overwrite-ack'));
  const zeroLanesWarning = document.getElementById('existing-plan-zero-lanes-warning');
  const loadPlanToBoardBtn = document.getElementById('load-plan-to-board-btn');
  const loadPlanWarnings = document.getElementById('load-plan-warnings');
  const loadPlanWarningsList = document.getElementById('load-plan-warnings-list');
  const titleDiffersWarning = document.getElementById('write-title-differs-warning');
  const titleDiffersWarningText = document.getElementById('write-title-differs-warning-text');
  const titleDiffersAckCheckbox = /** @type {HTMLInputElement} */ (document.getElementById('write-title-differs-ack'));
  const targetPathsLine = document.getElementById('write-target-paths-line');
  const teamsProseWarning = document.getElementById('write-teams-prose-warning');

  // The full { path, title, lanes } records from the latest /plans fetch,
  // kept so the existing-plan select's change handler and the zero-lanes
  // warning can look a plan back up by path without a second request.
  let currentPlans = [];

  copyPlanPathBtn?.addEventListener('click', async () => {
    const text = planPathText?.textContent || '';
    const ok = await copyText(text);
    announce(ok ? 'Plan file path copied.' : 'Copy failed. Select the text and copy it manually.');
  });

  function setStatus(text, tone) {
    if (!statusLine) return;
    statusLine.textContent = text;
    if (tone) statusLine.setAttribute('data-tone', tone);
    else statusLine.removeAttribute('data-tone');
  }

  /** Disables the Confirm button, every place this dialog does that (finding
   * 3, 2026-09-06 completion review). A disabled element cannot hold focus,
   * so if Confirm currently has it, the browser drops focus to <body>,
   * stranding a keyboard or screen reader user with no sense of where they
   * landed. Moving focus to the dialog's own Close button first keeps focus
   * inside the dialog and on a real, always present, always enabled
   * control. */
  function disableConfirmButton() {
    if (!confirmBtn) return;
    if (document.activeElement === confirmBtn) {
      closeBtn?.focus();
    }
    confirmBtn.setAttribute('disabled', '');
  }

  /** Confirm is disabled whenever the latest preview reported an existing
   * file (exists: true, in either write mode) until the "I understand this
   * replaces the existing file" checkbox is checked. This is the only gate
   * on Confirm for an overwrite; every preview resets the checkbox, so a
   * fresh preview always requires a fresh acknowledgement. The lane title
   * gate (see updateWriteGating) always wins over both: an untitled writer
   * or researcher slot keeps Confirm disabled regardless of the overwrite
   * checkbox. */
  function updateConfirmAvailability() {
    if (!confirmBtn) return;
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
    // the overwrite acknowledgement checkbox gates Confirm whenever the
    // latest preview reported an existing file OR the currently loaded
    // plan import still carries parse warnings - same single checkbox,
    // same reasoning as an ordinary overwrite (see showPreview, which
    // shows the panel and its message for either reason).
    const overwriteAckRequired = state.writeDialog.previewExists
      || (state.writeDialog.importWarnings && state.writeDialog.importWarnings.length > 0);
    if (firstUntitledLaneLabel()) {
      disableConfirmButton();
    } else if (state.mode === 'update' && !state.existingPlanPath) {
      disableConfirmButton();
    } else if (overwriteAckRequired && !state.writeDialog.overwriteAcked) {
      disableConfirmButton();
    } else if (state.writeDialog.titleDiffersPending && !state.writeDialog.titleDiffersAcked) {
      disableConfirmButton();
    } else {
      confirmBtn.removeAttribute('disabled');
    }
  }

  /** Every filled writer or researcher slot needs a non-empty lane title
   * (see firstUntitledLaneLabel); while one is missing, Preview and Confirm
   * both stay disabled and the status line names the first offending lane
   * instead of the normal "choose a target folder" message. Returns true
   * when the gate is active (caller should not overwrite the status line
   * it just set), false when the dialog's normal flow should continue. */
  function updateWriteGating() {
    const untitled = firstUntitledLaneLabel();
    if (untitled) {
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      setStatus(`Add a lane title to the untitled ${untitled} before previewing.`, 'error');
      return true;
    }
    // Update mode with no existing plan selected (including the empty-folder
    // case, see refreshPlans) has nothing to diff or write against: Preview
    // and Confirm both stay disabled and the status line says so, exactly
    // like the title gate above.
    if (state.mode === 'update' && !state.existingPlanPath) {
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      setStatus('Choose an existing plan before previewing.', 'error');
      return true;
    }
    // Confirm's own availability is not touched here: it stays whatever
    // resetDialogResults just set (disabled) until a preview explicitly
    // re-evaluates it via updateConfirmAvailability. Only Preview reacts to
    // the title gate clearing on its own.
    previewBtn?.removeAttribute('disabled');
    return false;
  }

  function renderTeamsProseWarning(data) {
    if (!teamsProseWarning) return;
    const reportDropped = data && data.report && data.report.teamsProseDropped === true;
    const dropped = Boolean(data && data.teamsProseDropped === true) || reportDropped;
    if (dropped) teamsProseWarning.removeAttribute('hidden');
    else teamsProseWarning.setAttribute('hidden', '');
  }

  /** Shared by every place that resets the dialog's results and needs to
   * show either the lane-title gate's error or the normal default status -
   * never both, and never leaving a stale message from before the reset. */
  function refreshGateAndStatus() {
    if (!updateWriteGating()) setStatus('Choose a target folder, then preview.');
  }

  /** Looks up the { path, title, lanes } record for a plan path from the
   * most recent /api/lane-planner/plans response. Returns null when no
   * plans have loaded yet or the path does not match any of them (e.g. the
   * target folder changed since). */
  function planRecordFor(path) {
    return currentPlans.find((p) => p.path === path) || null;
  }

  /** Update mode only: shows a visible warning when the selected existing
   * plan's lanes array is empty or missing, since the write API can only
   * update a lane it recognizes by id - every layout lane will be appended
   * as new instead. Hidden in new-plan mode or once a plan with recognized
   * lanes is selected. */
  function updateZeroLanesWarning() {
    if (!zeroLanesWarning) return;
    const plan = state.mode === 'update' ? planRecordFor(state.existingPlanPath) : null;
    const zeroLanes = !!plan && (!Array.isArray(plan.lanes) || plan.lanes.length === 0);
    if (zeroLanes) {
      zeroLanesWarning.textContent = 'This plan has no recognized lanes yet. Every layout lane will be appended rather than updated.';
      zeroLanesWarning.removeAttribute('hidden');
    } else {
      zeroLanesWarning.setAttribute('hidden', '');
    }
  }

  overwriteAckCheckbox?.addEventListener('change', () => {
    state.writeDialog.overwriteAcked = !!overwriteAckCheckbox.checked;
    updateConfirmAvailability();
  });
  titleDiffersAckCheckbox?.addEventListener('change', () => {
    state.writeDialog.titleDiffersAcked = !!titleDiffersAckCheckbox.checked;
    updateConfirmAvailability();
  });

  async function refreshTargets() {
    const res = await apiFetch('/api/lane-planner/targets');
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load target folders from /api/lane-planner/targets.', 'error');
      return;
    }
    const targets = (res.ok && res.json && res.json.dirs) || [state.targetDocsDir];
    if (targetSelect) {
      targetSelect.innerHTML = '';
      targets.forEach((t) => targetSelect.appendChild(el('option', { value: t, selected: t === state.targetDocsDir ? true : undefined, text: t })));
    }
  }

  async function refreshPlans() {
    if (!existingSelect) return;
    const res = await apiFetch(`/api/lane-planner/plans?dir=${encodeURIComponent(state.targetDocsDir)}`);
    if (!res.ok && !MOCK_ENABLED) {
      setStatus('Could not load existing plans from /api/lane-planner/plans.', 'error');
      currentPlans = [];
      state.existingPlanPath = null;
      state.existingPlanLanes = [];
      existingSelect.innerHTML = '';
      updateZeroLanesWarning();
      // Keep the specific "could not load" message above; only apply the
      // gate's disabling, not its own status text (refreshGateAndStatus
      // would overwrite the message just set).
      previewBtn?.setAttribute('disabled', '');
      disableConfirmButton();
      renderAll();
      return;
    }
    const plans = (res.ok && res.json && res.json.plans) || [];
    currentPlans = plans;
    existingSelect.innerHTML = '';
    if (!plans.length) {
      // A folder with no PLAN-*.md files must not keep the previous
      // folder's selection around (it no longer means anything here): clear
      // it, show a disabled placeholder in the picker, and let the gating
      // functions below disable Preview/Confirm until a real plan exists.
      state.existingPlanPath = null;
      state.existingPlanLanes = [];
      existingSelect.appendChild(el('option', { value: '', text: 'No plans in this folder', disabled: true, selected: true }));
      loadPlanToBoardBtn?.setAttribute('disabled', '');
      updateZeroLanesWarning();
      refreshGateAndStatus();
      // Clearing existingPlanPath/Lanes changes what buildLayout() (update
      // mode) computes: refresh the board/preview behind the dialog too.
      renderAll();
      return;
    }
    plans.forEach((p) => {
      const laneCount = Array.isArray(p.lanes) ? p.lanes.length : 0;
      const label = `${basenameOf(p.path)} (${laneCount} lane${laneCount === 1 ? '' : 's'})`;
      existingSelect.appendChild(el('option', { value: p.path, text: label }));
    });
    // Keep the current selection when it is still present in the refreshed
    // list (H-A, wave 2 round 5): a dialog reopen must not silently snap
    // the picker back to the folder's first plan while the rest of the
    // dialog (and the board behind it) still reflects the plan actually
    // loaded. Only fall back to plans[0] when the current path is gone.
    const stillPresent = state.existingPlanPath && plans.some((p) => p.path === state.existingPlanPath);
    const chosen = stillPresent ? state.existingPlanPath : plans[0].path;
    state.existingPlanPath = chosen;
    state.existingPlanLanes = (planRecordFor(chosen) || {}).lanes || [];
    existingSelect.value = chosen;
    loadPlanToBoardBtn?.removeAttribute('disabled');
    updateZeroLanesWarning();
    refreshGateAndStatus();
    renderAll();
  }

  loadPlanToBoardBtn?.addEventListener('click', async () => {
    if (!state.existingPlanPath) return;
    setStatus('Loading plan...');
    if (loadPlanWarnings) loadPlanWarnings.setAttribute('hidden', '');
    if (loadPlanWarningsList) loadPlanWarningsList.innerHTML = '';
    const res = await apiFetch(`/api/lane-planner/plan?path=${encodeURIComponent(state.existingPlanPath)}`);
    if (!res.ok || !res.json) {
      setStatus(errorTextFrom(res, 'Could not load plan from /api/lane-planner/plan.'), 'error');
      return;
    }
    const markdown = res.json.markdown || res.json.text || res.json.content || (typeof res.json === 'string' ? res.json : '');
    const parsed = parsePlanLanes(markdown);
    const laneCount = Array.isArray(parsed.lanes) ? parsed.lanes.length : 0;
    if (isBoardNotEmpty()) {
      // Bug fix (2026-09-06 merge review): confirmDialog takes a single
      // { title, message, confirmLabel } object (see dialogs.js) - the
      // previous call here passed a bare string plus an unrecognized
      // `okText` option, so the confirmation text and button label were
      // both silently dropped in favor of the generic defaults.
      const confirmed = await confirmDialog({
        title: 'Replace current board',
        message: `Replace current board with the ${laneCount} lanes from this plan?`,
        confirmLabel: 'Replace board',
      });
      if (!confirmed) {
        setStatus('Import cancelled.');
        return;
      }
    }
    loadPlanIntoBoard(parsed, markdown);
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports):
    // remember this import's parse warnings so the Write dialog can both
    // show them (already handled below) and require the overwrite
    // acknowledgement checkbox before Confirm while any remain (see
    // showPreview and updateConfirmAvailability).
    const importWarnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((warning) => String(warning)) : [];
    parsed.warnings = importWarnings;
    state.writeDialog.importWarnings = [...importWarnings];
    if (importWarnings.length && loadPlanWarnings && loadPlanWarningsList) {
      loadPlanWarningsList.innerHTML = '';
      importWarnings.forEach((w) => {
        loadPlanWarningsList.appendChild(el('li', { text: w }));
      });
      loadPlanWarnings.removeAttribute('hidden');
    }
    setStatus(`Loaded ${laneCount} lanes into the board.`, 'ok');
  });

  openBtn?.addEventListener('click', async () => {
    state.targetDocsDir = targetSelect?.value || state.targetDocsDir;
    resetDialogResults();
    refreshGateAndStatus();
    dialog.showModal();
    // These run after showModal so the dialog is visibly open while they
    // load; each sets its own error status on failure, which must survive
    // (not be stomped by the generic message set just above).
    await refreshTargets();
    if (state.mode === 'update') await refreshPlans();
  });
  closeBtn?.addEventListener('click', () => dialog.close());

  // A previous preview/confirm's output must never linger once the target,
  // mode, or existing plan changes underneath it: it would show a stale
  // diff, a stale written-paths list, or a stale sha256 next to a fresh
  // request. Reset every result surface back to "not previewed yet".
  function resetDialogResults() {
    if (previewPre) { previewPre.textContent = ''; previewPre.setAttribute('hidden', ''); }
    if (reportBox) reportBox.setAttribute('hidden', '');
    if (resultBox) resultBox.setAttribute('hidden', '');
    const warningsBox = document.getElementById('write-result-warnings');
    if (warningsBox) warningsBox.setAttribute('hidden', '');
    if (loadPlanWarnings) loadPlanWarnings.setAttribute('hidden', '');
    if (loadPlanWarningsList) loadPlanWarningsList.innerHTML = '';
    if (overwriteWarning) overwriteWarning.setAttribute('hidden', '');
    if (overwriteWarningText) overwriteWarningText.textContent = '';
    if (overwriteAckCheckbox) overwriteAckCheckbox.checked = false;
    if (titleDiffersWarning) titleDiffersWarning.setAttribute('hidden', '');
    if (titleDiffersWarningText) titleDiffersWarningText.textContent = '';
    if (titleDiffersAckCheckbox) titleDiffersAckCheckbox.checked = false;
    if (teamsProseWarning) teamsProseWarning.setAttribute('hidden', '');
    if (targetPathsLine) { targetPathsLine.textContent = ''; targetPathsLine.setAttribute('hidden', ''); }
    disableConfirmButton();
    state.writeDialog.previewSha256 = null;
    state.writeDialog.previewText = '';
    state.writeDialog.previewExists = false;
    state.writeDialog.overwriteAcked = false;
    state.writeDialog.titleDiffersPending = false;
    state.writeDialog.titleDiffersAcked = false;
  }

  document.querySelectorAll('[data-write-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.getAttribute('data-write-mode');
      state.mode = mode;
      document.querySelectorAll('[data-write-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (existingField) existingField.toggleAttribute('hidden', mode !== 'update');
      resetDialogResults();
      refreshGateAndStatus();
      // buildLayout()'s lane-id assignment and the always-visible preview
      // pane's label (see renderPreview) both depend on state.mode: a mode
      // switch must refresh the board/preview behind the dialog, not just
      // this dialog's own fields.
      renderAll();
      if (mode === 'update') {
        if (state.existingPlanPath) loadPlanToBoardBtn?.removeAttribute('disabled');
        else loadPlanToBoardBtn?.setAttribute('disabled', '');
        await refreshPlans();
      } else {
        updateZeroLanesWarning();
      }
    });
  });

  targetSelect?.addEventListener('change', async () => {
    state.targetDocsDir = targetSelect.value;
    resetDialogResults();
    refreshGateAndStatus();
    if (state.mode === 'update') await refreshPlans();
  });
  existingSelect?.addEventListener('change', () => {
    state.existingPlanPath = existingSelect.value || null;
    state.existingPlanLanes = (planRecordFor(state.existingPlanPath) || {}).lanes || [];
    if (state.existingPlanPath) {
      loadPlanToBoardBtn?.removeAttribute('disabled');
    } else {
      loadPlanToBoardBtn?.setAttribute('disabled', '');
    }
    resetDialogResults();
    refreshGateAndStatus();
    updateZeroLanesWarning();
    // The selected plan's lanes feed buildLayout()'s update-mode id
    // matching: refresh the board/preview behind the dialog too.
    renderAll();
  });

  function fillReportList(id, items) {
    const ul = document.getElementById(id);
    if (!ul) return;
    ul.innerHTML = '';
    (items || []).forEach((i) => ul.appendChild(el('li', { text: i })));
    if (!items || !items.length) ul.appendChild(el('li', { text: '(none)' }));
  }

  /** Renders one preview response ({ targetPath, exists, sha256, text, diff,
   * report, runTreeCommand, runTreePath }) into the dialog. Shared by a
   * normal Preview click and a 409 write response's embedded fresh preview. */
  function showPreview(data) {
    state.writeDialog.previewSha256 = data.sha256 ?? null;
    state.writeDialog.previewText = data.diff ?? data.text ?? '';
    // Every fresh preview resets both acknowledgements: a checkbox checked
    // against a previous preview must never carry forward and silently
    // clear a gate on this one, in either write mode.
    state.writeDialog.previewExists = !!data.exists;
    renderTeamsProseWarning(data);
    state.writeDialog.overwriteAcked = false;
    if (overwriteAckCheckbox) overwriteAckCheckbox.checked = false;
    // Coordinator ruling (2026-09-06 plan critique, unresolved imports): the
    // same overwrite panel and checkbox also cover a loaded plan's parse
    // warnings (see loadPlanToBoardBtn and updateConfirmAvailability),
    // shown even when this preview itself reports no existing-file
    // conflict, so there is a visible checkbox for the user to satisfy.
    const importWarnings = state.writeDialog.importWarnings || [];
    if (overwriteWarning) {
      if (data.exists) {
        if (overwriteWarningText) {
          overwriteWarningText.textContent = importWarnings.length
            ? `This will overwrite an existing file: ${data.targetPath}. The loaded plan also had ${importWarnings.length} parse warning(s); review them above.`
            : `This will overwrite an existing file: ${data.targetPath}`;
        }
        overwriteWarning.removeAttribute('hidden');
      } else if (importWarnings.length) {
        if (overwriteWarningText) {
          overwriteWarningText.textContent = `The loaded plan had ${importWarnings.length} parse warning(s); review them above before writing.`;
        }
        overwriteWarning.removeAttribute('hidden');
      } else {
        overwriteWarning.setAttribute('hidden', '');
      }
    }
    // Update mode: when the report names lanes whose file title no longer
    // matches this layout's title for that id (a stale /plans cache, a
    // concurrent edit, or a role mix that no longer lines up), a second,
    // distinct checkbox gates Confirm - separate from the overwrite
    // checkbox above, since this is a narrower and more surprising risk
    // (the wrong section gets rewritten, not just the whole file).
    const titleDiffers = (data.report && data.report.titleDiffers) || [];
    state.writeDialog.titleDiffersPending = titleDiffers.length > 0;
    state.writeDialog.titleDiffersAcked = false;
    if (titleDiffersAckCheckbox) titleDiffersAckCheckbox.checked = false;
    if (titleDiffersWarning) {
      if (titleDiffers.length) {
        if (titleDiffersWarningText) {
          titleDiffersWarningText.textContent = `Lane numbers no longer line up with the file: ${titleDiffers.join('; ')}`;
        }
        titleDiffersWarning.removeAttribute('hidden');
      } else {
        titleDiffersWarning.setAttribute('hidden', '');
      }
    }
    // The record tree location is invisible until Confirm actually runs the
    // script; showing it next to the target path here lets it be reviewed
    // before committing to the write.
    if (targetPathsLine) {
      if (data.targetPath || data.runTreePath) {
        targetPathsLine.textContent = `Target: ${data.targetPath || '(unknown)'}    Record tree: ${data.runTreePath || '(unknown)'}`;
        targetPathsLine.removeAttribute('hidden');
      } else {
        targetPathsLine.setAttribute('hidden', '');
      }
    }
    if (previewPre) {
      previewPre.textContent = state.writeDialog.previewText;
      previewPre.removeAttribute('hidden');
    }
    if (data.report && reportBox) {
      reportBox.removeAttribute('hidden');
      fillReportList('write-report-updated', data.report.updated);
      fillReportList('write-report-appended', data.report.appended);
      fillReportList('write-report-flagged-missing', data.report.flaggedMissing);
      fillReportList('write-report-title-differs', data.report.titleDiffers);
    } else if (reportBox) {
      reportBox.setAttribute('hidden', '');
    }
  }

  /** Every non-2xx response from the Write API carries a JSON body with an
   * `error` string (400 fence/validation, 403 guard, 413 body too large, 503
   * generator module missing); show it verbatim rather than a generic
   * message. */
  function errorTextFrom(res, fallback) {
    return (res.json && res.json.error) || fallback;
  }

  previewBtn?.addEventListener('click', async () => {
    resetDialogResults();
    setStatus('Requesting preview...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/preview', {
      method: 'POST',
      body: JSON.stringify({ layout }),
    });
    if (!res.ok || !res.json) {
      setStatus(errorTextFrom(res, 'Preview failed. Check the target folder and try again.'), 'error');
      return;
    }
    showPreview(res.json);
    if (res.json.exists) {
      setStatus('Preview ready. This will overwrite an existing file: check the box below, then confirm.', 'ok');
    } else {
      setStatus('Preview ready. Review it, then confirm.', 'ok');
    }
    updateConfirmAvailability();
  });

  confirmBtn?.addEventListener('click', async () => {
    setStatus('Writing...');
    const layout = toApiLayout(buildLayout());
    const res = await apiFetch('/api/lane-planner/write', {
      method: 'POST',
      body: JSON.stringify({ layout, confirm: true, sha256: state.writeDialog.previewSha256 }),
    });
    if (res.status === 409) {
      // Body is { error, preview }: show the fresh preview and require a
      // new confirm rather than auto-retrying the write.
      const freshPreview = res.json && res.json.preview;
      if (freshPreview) showPreview(freshPreview);
      // showPreview always resets the overwrite acknowledgement (see its own
      // comment): re-apply the gate so Confirm goes back to disabled when
      // the refreshed preview still reports an existing file.
      updateConfirmAvailability();
      setStatus(errorTextFrom(res, 'The file changed since the preview. Refreshed the preview above, review it and confirm again.'), 'error');
      return;
    }
    if (!res.ok || !res.json) {
      let fallback = 'Write failed. Nothing was overwritten.';
      if (res.status === 503) fallback = 'Write failed: the generator module is missing.';
      else if (res.status === 403) fallback = 'Write failed: not allowed.';
      else if (res.status === 400) fallback = 'Write failed: the request was rejected (fence or validation).';
      else if (res.status === 413) fallback = 'Write failed: the request body was too large.';
      setStatus(errorTextFrom(res, fallback), 'error');
      return;
    }
    const data = res.json;
    if (resultBox) {
      resultBox.removeAttribute('hidden');
      const ul = document.getElementById('write-result-paths');
      if (ul) {
        ul.innerHTML = '';
        (data.written || []).forEach((p) => ul.appendChild(el('li', { text: p })));
      }
      const scriptPre = document.getElementById('write-result-script');
      if (scriptPre) {
        const exitLine = typeof data.scriptExitCode === 'number' ? `(exit ${data.scriptExitCode})\n` : '';
        scriptPre.textContent = exitLine + (data.scriptOutput || '');
      }
      const warningsBox = document.getElementById('write-result-warnings');
      const warningsList = document.getElementById('write-result-warnings-list');
      if (warningsBox && warningsList) {
        warningsList.innerHTML = '';
        const warnings = data.scriptWarnings || [];
        if (warnings.length) {
          warnings.forEach((w) => warningsList.appendChild(el('li', { class: 'lp-status-line', 'data-tone': 'error', text: w })));
          warningsBox.removeAttribute('hidden');
        } else {
          warningsBox.setAttribute('hidden', '');
        }
      }
      // writeFailures names every extra file (lane seed, overrides note, work
      // order) that could not be saved, with only its error code. The plan
      // file itself did land, or this would be an error response.
      const failuresBox = document.getElementById('write-result-failures');
      const failuresList = document.getElementById('write-result-failures-list');
      if (failuresBox && failuresList) {
        failuresList.innerHTML = '';
        const failures = data.writeFailures || [];
        if (failures.length) {
          failures.forEach((f) => failuresList.appendChild(el('li', { class: 'lp-status-line', 'data-tone': 'error', text: `${f.path}: ${f.error}` })));
          failuresBox.removeAttribute('hidden');
        } else {
          failuresBox.setAttribute('hidden', '');
        }
      }
      // ordersSkipped names every order file left byte for byte because its
      // first line was not the marker (a hand edit removed it, protecting
      // hand-written prose). It is its own labeled list, separate from
      // scriptWarnings, since it is not a warning about the script: it is a
      // report of which orders were deliberately not touched.
      const ordersSkippedBox = document.getElementById('write-result-orders-skipped');
      const ordersSkippedList = document.getElementById('write-result-orders-skipped-list');
      if (ordersSkippedBox && ordersSkippedList) {
        ordersSkippedList.innerHTML = '';
        const ordersSkipped = data.ordersSkipped || [];
        if (ordersSkipped.length) {
          ordersSkipped.forEach((p) => ordersSkippedList.appendChild(el('li', { text: p })));
          ordersSkippedBox.removeAttribute('hidden');
        } else {
          ordersSkippedBox.setAttribute('hidden', '');
        }
      }
      // A file:// link is blocked by the browser from an http page, so the
      // path is shown as selectable text with a Copy path button instead
      // (same pattern as the kickoff prompt's copy button) rather than as
      // a link that would never actually open.
      if (planPathText && data.planPath) {
        planPathText.textContent = data.planPath;
      }
    }
    // The status line's precedence (script failure outranks warnings and
    // ordersSkipped, either of which outranks plain success) lives in
    // writeStatusFor, a pure function of `data` kept outside this handler
    // so it is directly unit testable. The script's own output stays
    // visible either way (see resultBox / scriptPre above, which are
    // shown unconditionally).
    const result = writeStatusFor(data);
    setStatus(result.text, result.tone);
    disableConfirmButton();
  });
}

export { initWriteDialog };
