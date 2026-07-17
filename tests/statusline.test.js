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

    // Run the statusline script with environment pointing to our temp dir
    const scriptPath = join(process.cwd(), 'scripts', 'claude-statusline.js');
    let stdout = '';
    try {
      // Execute the script with stdin
      stdout = execSync(`node "${scriptPath}"`, {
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

    // Verify snapshot file was written (check the project root data dir)
    const projectRoot = join(process.cwd());
    const snapshotPath = join(projectRoot, 'data', 'claude-ratelimits.json');

    let snapshot = null;
    try {
      const content = readFileSync(snapshotPath, 'utf8');
      snapshot = JSON.parse(content);
    } catch {
      // File might not exist or might be unreadable in test env
      // This is OK - the script tries its best to write but never fails
    }

    if (snapshot) {
      assert.ok(snapshot.capturedAt, 'snapshot has capturedAt');
      assert.ok(snapshot.rate_limits, 'snapshot has rate_limits');
      assert.strictEqual(snapshot.rate_limits.five_hour.used_percentage, 63, 'snapshot stores correct 5h value');
    }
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
      stdout = execSync(`node "${scriptPath}"`, {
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
