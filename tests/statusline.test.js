import test from 'node:test';
import assert from 'node:assert';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

test('statusline.js writes snapshot and outputs percentages', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    // Create a fake data directory for the script
    const dataDir = join(tmpDir, 'data');

    // Prepare stdin JSON with rate limits
    const input = JSON.stringify({
      model: { display_name: 'claude-fable' },
      rate_limits: {
        five_hour: {
          used_percentage: 63,
          resets_at: Math.floor(Date.now() / 1000) + 3600  // +1h in epoch seconds
        },
        seven_day: {
          used_percentage: 42,
          resets_at: Math.floor(Date.now() / 1000) + 86400 * 7
        }
      }
    });

    // Run the statusline script with environment pointing to our temp dir. The override
    // is mandatory: without it the script resolves its data dir from its own location and
    // this test overwrites the REAL data/claude-ratelimits.json on this Mac.
    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    let stdout = '';
    try {
      // Execute the script with stdin
      stdout = execSync(`CLAUDE_STATUSLINE_DATA_DIR="${dataDir}" node "${scriptPath}"`, {
        input,
        encoding: 'utf8',
        cwd: tmpDir
      });
    } catch (e) {
      // The script exits with 0 always, so this shouldn't happen
      throw e;
    }

    // Verify output contains both percentages
    assert.ok(stdout.includes('63'), 'output contains 5h percentage');
    assert.ok(stdout.includes('42'), 'output contains weekly percentage');
    assert.ok(stdout.includes('%'), 'output contains % sign');

    const snapshot = JSON.parse(readFileSync(join(dataDir, 'claude-ratelimits.json'), 'utf8'));
    assert.ok(snapshot.capturedAt, 'snapshot has capturedAt');
    assert.ok(snapshot.rate_limits, 'snapshot has rate_limits');
    assert.strictEqual(snapshot.rate_limits.five_hour.used_percentage, 63, 'snapshot stores correct 5h value');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js handles malformed stdin', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    // Send garbage JSON
    const input = 'not valid json {]';

    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    let stdout = '';
    try {
      stdout = execSync(`node "${scriptPath}"`, {
        input,
        encoding: 'utf8',
        cwd: tmpDir
      });
    } catch (e) {
      throw e;
    }

    // Must exit 0 even with bad input
    assert.ok(true, 'script exits 0 with malformed input');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js handles missing rate_limits', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    // Send valid JSON but no rate_limits
    const input = JSON.stringify({
      model: { display_name: 'claude-opus' }
    });

    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    let stdout = '';
    try {
      stdout = execSync(`node "${scriptPath}"`, {
        input,
        encoding: 'utf8',
        cwd: tmpDir
      });
    } catch (e) {
      throw e;
    }

    // Output the display_name when no rate_limits
    assert.ok(stdout.includes('claude-opus'), 'outputs display_name when no rate_limits');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js normalizes utilization alias', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    // Use 'utilization' instead of 'used_percentage'
    const input = JSON.stringify({
      rate_limits: {
        five_hour: {
          utilization: 75,  // alias instead of used_percentage
          resets_at: Math.floor(Date.now() / 1000) + 3600
        }
      }
    });

    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    let stdout = '';
    try {
      stdout = execSync(`CLAUDE_STATUSLINE_DATA_DIR="${join(tmpDir, 'data')}" node "${scriptPath}"`, {
        input,
        encoding: 'utf8',
        cwd: tmpDir
      });
    } catch (e) {
      throw e;
    }

    // Should output the value even with alias
    assert.ok(stdout.includes('75'), 'accepts utilization alias');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js merges buckets: five_hour update preserves old seven_day', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    const dataDir = join(tmpDir, 'data');
    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    const snapshotPath = join(dataDir, 'claude-ratelimits.json');

    // Run 1: five_hour + seven_day
    const input1 = JSON.stringify({
      rate_limits: {
        five_hour: {
          used_percentage: 50,
          resets_at: Math.floor(Date.now() / 1000) + 3600
        },
        seven_day: {
          used_percentage: 30,
          resets_at: Math.floor(Date.now() / 1000) + 86400 * 7
        }
      }
    });

    execSync(`CLAUDE_STATUSLINE_DATA_DIR="${dataDir}" node "${scriptPath}"`, {
      input: input1,
      encoding: 'utf8'
    });

    let snapshot1;
    try {
      const content = readFileSync(snapshotPath, 'utf8');
      snapshot1 = JSON.parse(content);
    } catch {
      assert.fail('could not read snapshot after first run');
    }

    assert.ok(snapshot1.rate_limits.five_hour, 'first snapshot has five_hour');
    assert.ok(snapshot1.rate_limits.seven_day, 'first snapshot has seven_day');
    const originalSevenDayCapturedAt = snapshot1.rate_limits.seven_day.capturedAt;

    // Run 2: only five_hour (simulating a render that doesn't include seven_day)
    const input2 = JSON.stringify({
      rate_limits: {
        five_hour: {
          used_percentage: 65,  // changed
          resets_at: Math.floor(Date.now() / 1000) + 3600
        }
      }
    });

    // Small delay to ensure capturedAt changes
    execSync('sleep 0.1', { shell: true });

    execSync(`CLAUDE_STATUSLINE_DATA_DIR="${dataDir}" node "${scriptPath}"`, {
      input: input2,
      encoding: 'utf8'
    });

    let snapshot2;
    try {
      const content = readFileSync(snapshotPath, 'utf8');
      snapshot2 = JSON.parse(content);
    } catch {
      assert.fail('could not read snapshot after second run');
    }

    assert.strictEqual(snapshot2.rate_limits.five_hour.used_percentage, 65, 'five_hour updated to 65');
    assert.ok(snapshot2.rate_limits.seven_day, 'seven_day preserved from first run');
    assert.strictEqual(snapshot2.rate_limits.seven_day.used_percentage, 30, 'seven_day value unchanged');
    assert.strictEqual(snapshot2.rate_limits.seven_day.capturedAt, originalSevenDayCapturedAt, 'seven_day capturedAt unchanged');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js per-bucket capturedAt stamped independently', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  try {
    const dataDir = join(tmpDir, 'data');
    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    const snapshotPath = join(dataDir, 'claude-ratelimits.json');

    const input = JSON.stringify({
      rate_limits: {
        five_hour: {
          used_percentage: 45,
          resets_at: Math.floor(Date.now() / 1000) + 3600
        },
        seven_day: {
          used_percentage: 20,
          resets_at: Math.floor(Date.now() / 1000) + 86400 * 7
        }
      }
    });

    execSync(`CLAUDE_STATUSLINE_DATA_DIR="${dataDir}" node "${scriptPath}"`, {
      input,
      encoding: 'utf8'
    });

    let snapshot;
    try {
      const content = readFileSync(snapshotPath, 'utf8');
      snapshot = JSON.parse(content);
    } catch {
      assert.fail('could not read snapshot');
    }

    assert.ok(snapshot.rate_limits.five_hour.capturedAt, 'five_hour has own capturedAt');
    assert.ok(snapshot.rate_limits.seven_day.capturedAt, 'seven_day has own capturedAt');
    // Both should be recent (within a few seconds)
    const now = Date.now();
    const fiveHourTime = new Date(snapshot.rate_limits.five_hour.capturedAt).getTime();
    const sevenDayTime = new Date(snapshot.rate_limits.seven_day.capturedAt).getTime();
    assert.ok(Math.abs(now - fiveHourTime) < 5000, 'five_hour capturedAt is recent');
    assert.ok(Math.abs(now - sevenDayTime) < 5000, 'seven_day capturedAt is recent');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------
// Concurrent sessions: several Claude Code sessions render this statusline at once, each
// carrying the rate-limit numbers IT last saw. Idle ones keep re-rendering figures that
// froze hours ago. Before 2026-08-06 the last writer simply won, so the snapshot flipped
// between three different 5-hour windows every few seconds and the dashboard showed
// whichever landed last.
// ---------------------------------------------------------------------------------------

const HOUR = 3600;

/** Runs the statusline once against an isolated data dir and returns the snapshot. */
function render(dataDir, rateLimits) {
  const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
  const stdout = execSync(`CLAUDE_STATUSLINE_DATA_DIR="${dataDir}" node "${scriptPath}"`, {
    input: JSON.stringify({ rate_limits: rateLimits }),
    encoding: 'utf8'
  });
  const snapshot = JSON.parse(readFileSync(join(dataDir, 'claude-ratelimits.json'), 'utf8'));
  return { stdout, snapshot };
}

test('statusline.js: a session frozen on an expired window cannot overwrite the live one', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  const dataDir = join(tmpDir, 'data');
  try {
    const nowSec = Math.floor(Date.now() / 1000);

    // The live session: current 5-hour window, resets in 3h.
    render(dataDir, { five_hour: { used_percentage: 41, resets_at: nowSec + 3 * HOUR } });

    // An idle session re-renders a window that ended 2h ago, still showing 19%.
    const { snapshot } = render(dataDir, {
      five_hour: { used_percentage: 19, resets_at: nowSec - 2 * HOUR }
    });

    assert.strictEqual(snapshot.rate_limits.five_hour.used_percentage, 41, 'keeps the live window');
    assert.strictEqual(
      snapshot.rate_limits.five_hour.resets_at,
      nowSec + 3 * HOUR,
      'keeps the live reset time'
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js: within one window the higher reading wins, whatever the order', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  const dataDir = join(tmpDir, 'data');
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const resets = nowSec + 2 * HOUR;

    render(dataDir, { seven_day: { used_percentage: 8, resets_at: resets } });
    // A session whose numbers froze earlier in the same window reports less usage.
    const { snapshot, stdout } = render(dataDir, {
      seven_day: { used_percentage: 3, resets_at: resets }
    });

    assert.strictEqual(snapshot.rate_limits.seven_day.used_percentage, 8, 'usage never walks back');
    assert.ok(stdout.includes('8'), 'the prompt shows the merged truth, not the stale reading');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js: a genuinely new window replaces the old one even at lower usage', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  const dataDir = join(tmpDir, 'data');
  try {
    const nowSec = Math.floor(Date.now() / 1000);

    render(dataDir, { five_hour: { used_percentage: 97, resets_at: nowSec + 60 } });
    // The window rolls over: usage drops to 0 and the reset jumps 5 hours out.
    const { snapshot } = render(dataDir, {
      five_hour: { used_percentage: 0, resets_at: nowSec + 5 * HOUR }
    });

    assert.strictEqual(snapshot.rate_limits.five_hour.used_percentage, 0, 'resets are honoured');
    assert.strictEqual(snapshot.rate_limits.five_hour.resets_at, nowSec + 5 * HOUR);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js: replaying the 2026-08-06 three-session thrash settles on the live window', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  const dataDir = join(tmpDir, 'data');
  try {
    // The three readings observed alternating in the real file, 5 hours apart.
    const nowSec = Math.floor(Date.now() / 1000);
    const live = { used_percentage: 12, resets_at: nowSec + 3 * HOUR };
    const endedTwoHoursAgo = { used_percentage: 19, resets_at: nowSec - 2 * HOUR };
    const endedSevenHoursAgo = { used_percentage: 19, resets_at: nowSec - 7 * HOUR };

    for (const five_hour of [endedTwoHoursAgo, live, endedSevenHoursAgo, endedTwoHoursAgo]) {
      render(dataDir, { five_hour });
    }
    const snapshot = JSON.parse(readFileSync(join(dataDir, 'claude-ratelimits.json'), 'utf8'));

    assert.strictEqual(snapshot.rate_limits.five_hour.used_percentage, 12, 'no flapping');
    assert.strictEqual(snapshot.rate_limits.five_hour.resets_at, live.resets_at);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('statusline.js: a rejected reading keeps its original capturedAt so freezes stay visible', (t) => {
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'statusline-test-'));
  const dataDir = join(tmpDir, 'data');
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const resets = nowSec + 2 * HOUR;

    const first = render(dataDir, { seven_day: { used_percentage: 30, resets_at: resets } });
    const stampedAt = first.snapshot.rate_limits.seven_day.capturedAt;

    const { snapshot } = render(dataDir, { seven_day: { used_percentage: 10, resets_at: resets } });

    assert.strictEqual(snapshot.rate_limits.seven_day.used_percentage, 30);
    assert.strictEqual(
      snapshot.rate_limits.seven_day.capturedAt,
      stampedAt,
      'capturedAt is not refreshed by a reading we refused'
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
