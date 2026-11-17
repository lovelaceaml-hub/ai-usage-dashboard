import test from 'node:test';
import assert from 'node:assert';
import {
  resetUrgency,
  limitGaugeBar,
  limitGaugeRing,
  RESET_SOON_MS,
  tabKeyForNavigation,
} from '../dashboard/lib.js';
import { renderOverview } from '../dashboard/tabs/overview.js';

const NOW = new Date('2026-07-31T02:00:00.000Z');
const at = (msFromNow) => new Date(NOW.getTime() + msFromNow).toISOString();

// The HTML builders call formatCountdown/resetUrgency with no `now` argument,
// so their fixtures have to hang off the real clock rather than NOW.
const fromRealNow = (msFromNow) => new Date(Date.now() + msFromNow).toISOString();

const MIN = 60_000;
const HOUR = 3_600_000;

test('tabKeyForNavigation supports the horizontal ARIA tabs keyboard pattern', () => {
  const keys = ['overview', 'claude', 'codex', 'history'];
  assert.strictEqual(tabKeyForNavigation('claude', 'ArrowRight', keys), 'codex');
  assert.strictEqual(tabKeyForNavigation('claude', 'ArrowLeft', keys), 'overview');
  assert.strictEqual(tabKeyForNavigation('history', 'ArrowRight', keys), 'overview', 'wraps right');
  assert.strictEqual(tabKeyForNavigation('overview', 'ArrowLeft', keys), 'history', 'wraps left');
  assert.strictEqual(tabKeyForNavigation('codex', 'Home', keys), 'overview');
  assert.strictEqual(tabKeyForNavigation('claude', 'End', keys), 'history');
  assert.strictEqual(tabKeyForNavigation('claude', 'Tab', keys), null, 'leaves ordinary Tab alone');
});

test('resetUrgency flags only live resets inside the hour', () => {
  assert.strictEqual(resetUrgency(null, NOW), null, 'missing');
  assert.strictEqual(resetUrgency('not-a-date', NOW), null, 'unparseable');
  assert.strictEqual(resetUrgency(at(-MIN), NOW), null, 'already past');
  assert.strictEqual(resetUrgency(at(0), NOW), null, 'exactly now counts as past');
  assert.strictEqual(resetUrgency(at(34 * MIN), NOW), 'soon');
  assert.strictEqual(resetUrgency(at(RESET_SOON_MS), NOW), 'soon', 'inclusive boundary');
  assert.strictEqual(resetUrgency(at(RESET_SOON_MS + 1000), NOW), null, 'just outside');
});

test('limitGaugeBar marks the countdown chip urgent inside the hour', () => {
  const soon = limitGaugeBar({ label: '5-hour', pct: 97, resetsAt: fromRealNow(34 * MIN) });
  assert.match(soon, /lg-bar__countdown-chip" data-urgency="soon"/);

  const later = limitGaugeBar({ label: 'Weekly', pct: 65, resetsAt: fromRealNow(5 * HOUR) });
  assert.match(later, /lg-bar__countdown-chip">/, 'chip still renders');
  assert.doesNotMatch(later, /data-urgency/, 'but carries no urgency');
});

test('limitGaugeBar renders no countdown chip at all when the reading is not trustworthy', () => {
  for (const flags of [{ stale: true }, { expired: true }, { suspect: true }]) {
    const html = limitGaugeBar({
      label: '5-hour', pct: 97, resetsAt: fromRealNow(34 * MIN), ...flags,
    });
    const why = JSON.stringify(flags);
    assert.doesNotMatch(html, /countdown-chip/, `no chip when ${why}`);
    assert.doesNotMatch(html, /data-urgency/, `no urgency when ${why}`);
  }
});

test('limitGaugeRing marks the reset line urgent only when the reading is trustworthy', () => {
  const soon = limitGaugeRing({ label: '5-hour', pct: 97, resetsAt: fromRealNow(20 * MIN) });
  assert.match(soon, /lg-ring-meta__reset" data-urgency="soon"/);

  const later = limitGaugeRing({ label: 'Weekly', pct: 65, resetsAt: fromRealNow(5 * HOUR) });
  assert.doesNotMatch(later, /data-urgency/);

  for (const flags of [{ stale: true }, { expired: true }, { suspect: true }]) {
    const html = limitGaugeRing({
      label: '5-hour', pct: 97, resetsAt: fromRealNow(20 * MIN), ...flags,
    });
    assert.doesNotMatch(html, /data-urgency/, `no urgency when ${JSON.stringify(flags)}`);
  }
});

/** renderOverview only ever assigns innerHTML, so a plain object stands in
 * for the DOM node and keeps this test framework-free. */
function overviewHtml(providers, alerts = []) {
  const panel = { innerHTML: '' };
  renderOverview(/** @type {any} */ (panel), { status: { generatedAt: new Date().toISOString(), providers, alerts } });
  return panel.innerHTML;
}

test('Overview banners a reset landing within the hour, and only that window', () => {
  const html = overviewHtml({
    claude: {
      ok: true,
      windows: [
        { key: 'five_hour', label: '5-hour', utilization: 97, resetsAt: fromRealNow(34 * MIN) },
        { key: 'seven_day', label: 'Weekly', utilization: 65, resetsAt: fromRealNow(5 * 24 * HOUR) },
      ],
    },
  });
  assert.match(html, /Claude — 5-hour resets soon/);
  assert.doesNotMatch(html, /Weekly resets soon/);
});

test('Overview shows the threshold alert and the reset-soon banner together', () => {
  // A maxed window about to roll over is exactly the case where both are
  // useful: "you're out, and it's nearly over."
  const resetsAt = fromRealNow(20 * MIN);
  const html = overviewHtml(
    { claude: { ok: true, windows: [{ key: 'five_hour', label: '5-hour', utilization: 97, resetsAt }] } },
    [{ provider: 'claude', windowKey: 'five_hour', threshold: 95, firedAt: new Date().toISOString() }],
  );
  assert.match(html, /5-hour limit at 97%/, 'threshold alert');
  assert.match(html, /5-hour resets soon/, 'reset-soon banner');
});

test('Overview stays quiet about resets it cannot trust', () => {
  const resetsAt = fromRealNow(20 * MIN);
  const cases = {
    stale: { ok: true, stale: true, windows: [{ key: 'five_hour', label: '5-hour', utilization: 97, resetsAt }] },
    suspect: { ok: true, windows: [{ key: 'five_hour', label: '5-hour', utilization: 97, resetsAt, suspect: true }] },
    expired: { ok: true, windows: [{ key: 'five_hour', label: '5-hour', utilization: 97, resetsAt, expired: true }] },
  };
  for (const [why, provider] of Object.entries(cases)) {
    assert.doesNotMatch(overviewHtml({ claude: provider }), /resets soon/, why);
  }
});

test('gauges hide stale, refused and malformed readings instead of advertising headroom', () => {
  for (const render of [limitGaugeBar,limitGaugeRing]) {
    for (const bad of [{stale:true},{limitReached:true},{pct:-1},{pct:101},{pct:NaN},{resetsAt:'invalid'}]) {
      const html=render({label:'Usage',pct:0,resetsAt:fromRealNow(HOUR),...bad});
      assert.doesNotMatch(html,/>0%<|>101%<|>-1%<|>NaN%<|data-status="ok"/);
    }
  }
});

test('Copilot overview shows current credits and billing access without reusing expired balances', () => {
  const provider={ok:true,windows:[],creditUsage:{used:10,allowance:7000,remaining:6990,period:new Date().toISOString().slice(0,7),resetsAt:fromRealNow(HOUR)}};
  assert.match(overviewHtml({copilot:provider}),/6990 of 7000/);
  provider.creditUsage.period='2020-01';
  assert.doesNotMatch(overviewHtml({copilot:provider}),/6990/);
  assert.match(overviewHtml({copilot:{ok:false,error:'Connect billing',windows:[]}}),/>Connect billing<\/a>/);
});
test('a stopped collector cannot preserve current percentages or credit balances', () => {
  const panel={innerHTML:''};
  renderOverview(panel,{status:{generatedAt:'2020-01-01T00:00:00Z',providers:{copilot:{ok:true,windows:[{label:'Monthly',utilization:0,resetsAt:fromRealNow(HOUR)}],creditUsage:{used:0,allowance:7000,remaining:7000,period:new Date().toISOString().slice(0,7),resetsAt:fromRealNow(HOUR)}}}}});
  assert.doesNotMatch(panel.innerHTML,/>0%<|7000 of 7000/);
});
