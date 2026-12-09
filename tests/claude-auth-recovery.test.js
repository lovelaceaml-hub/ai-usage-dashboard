/**
 * Regression tests for the 2026-07-30 "Claude usage frozen at 2:11 PM" failure.
 *
 * Two independent bugs let an expired OAuth token go unrepaired for hours:
 *
 *   1. scripts/refresh-claude-auth.sh skipped whenever `pgrep -x claude` matched
 *      anything. The Claude desktop app runs ~20 processes named exactly
 *      "claude" from its bundled copy, so with the app open the scheduled
 *      refresh skipped every single cycle and never renewed the token.
 *   2. collector/providers/claude.js answered auth failures from the statusline
 *      snapshot and returned as if nothing was wrong, so the collector's
 *      self-heal kickstart (which only ran on a thrown auth error) never fired.
 *
 * These tests pin both fixes.
 */
import test from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

const DESKTOP_COMM =
  '/Users/anthony/Library/Application Support/Claude/claude-code/2.1.219/claude.app/Contents/MacOS/claude';

/**
 * Build an isolated sandbox: a copy of the refresh script, a fake HOME holding a
 * stub `claude`, and stub `security`/`pgrep`/`ps` on PATH. Nothing here can
 * touch the real Keychain, the real CLI, or the real data directory.
 *
 * @param {{expiresInMs:number, pids:Array<{pid:number, comm:string}>, expiresAfterRefreshMs?:number}} opts
 */
function makeSandbox(opts) {
  const root = mkdtempSync(join(os.tmpdir(), 'claude-refresh-'));
  const binDir = join(root, 'bin');
  const homeDir = join(root, 'home');
  const dataDir = join(root, 'data');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(homeDir, '.local', 'bin'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });

  // The script sources scripts/lib/find-node.sh to find Node, and hands Keychain
  // dumps to scripts/keychain-candidates.mjs; without them it cannot parse expiry.
  for (const rel of ['refresh-claude-auth.sh', 'lib/find-node.sh', 'keychain-candidates.mjs']) {
    copyFileSync(join(process.cwd(), 'scripts', rel), join(root, 'scripts', rel));
  }

  const write = (path, body) => {
    writeFileSync(path, body, 'utf8');
    chmodSync(path, 0o755);
  };

  // A real credentials entry carries a refresh token; the script now refuses to
  // even try a renewal without one (nothing but a human sign-in can fix that).
  // opts.refreshToken: '' models the emptied entry seen on 2026-08-05.
  const refreshToken = opts.refreshToken != null ? opts.refreshToken : 'refresh-token-1';
  const expiresAt = Date.now() + opts.expiresInMs;
  const afterExpiresAt =
    opts.expiresAfterRefreshMs != null ? Date.now() + opts.expiresAfterRefreshMs : expiresAt;

  // `security find-generic-password -s ... -w` -> credentials JSON. The second
  // and later calls report the post-refresh expiry so the script's verification
  // step has something to compare against.
  write(
    join(binDir, 'security'),
    `#!/bin/bash
COUNT_FILE="${root}/security-calls"
N=0; [ -f "$COUNT_FILE" ] && N=$(cat "$COUNT_FILE")
N=$((N + 1)); echo "$N" > "$COUNT_FILE"
if [ "$N" -ge 2 ]; then
  echo '{"claudeAiOauth":{"expiresAt":${afterExpiresAt},"refreshToken":"${refreshToken}"}}'
else
  echo '{"claudeAiOauth":{"expiresAt":${expiresAt},"refreshToken":"${refreshToken}"}}'
fi
`
  );

  const pidList = opts.pids.map((p) => p.pid).join('\n');
  write(
    join(binDir, 'pgrep'),
    `#!/bin/bash
[ -z "${pidList}" ] && exit 1
cat <<'EOF'
${pidList}
EOF
`
  );

  // Only the `ps -p <pid> -o comm=` form is used by the script.
  const psCases = opts.pids
    .map((p) => `    ${p.pid}) echo '${p.comm}' ;;`)
    .join('\n');
  write(
    join(binDir, 'ps'),
    `#!/bin/bash
if [ "$1" = "-p" ]; then
  case "$2" in
${psCases}
    *) exit 1 ;;
  esac
  exit 0
fi
exit 1
`
  );

  // Stub CLI: records that a refresh was actually attempted. opts.cliExit /
  // opts.cliOutput model a CLI that fails and says why on stdout.
  write(
    join(homeDir, '.local', 'bin', 'claude'),
    `#!/bin/bash
echo "invoked $@" >> "${root}/claude-invocations"
${opts.cliOutput ? `echo '${opts.cliOutput}'` : ''}
exit ${opts.cliExit != null ? opts.cliExit : 0}
`
  );

  return { root, binDir, homeDir, dataDir };
}

/** @param {{root:string, binDir:string, homeDir:string}} sb */
function runRefresh(sb) {
  execFileSync('bash', [join(sb.root, 'scripts', 'refresh-claude-auth.sh')], {
    env: {
      PATH: `${sb.binDir}:${process.env.PATH}`,
      HOME: sb.homeDir,
    },
    encoding: 'utf8',
  });
  const logPath = join(sb.root, 'data', 'claude-refresh.log');
  return {
    log: existsSync(logPath) ? readFileSync(logPath, 'utf8') : '',
    refreshed: existsSync(join(sb.root, 'claude-invocations')),
    state: existsSync(join(sb.root, 'data', 'claude-auth-state.json'))
      ? JSON.parse(readFileSync(join(sb.root, 'data', 'claude-auth-state.json'), 'utf8'))
      : null,
  };
}

test('refresh runs when only the desktop app is up (the bug that froze usage)', (t) => {
  const sb = makeSandbox({
    expiresInMs: 60 * 60 * 1000, // 1h left: under the 5h threshold, refresh is due
    expiresAfterRefreshMs: 8 * 60 * 60 * 1000,
    pids: [
      { pid: 3059, comm: DESKTOP_COMM },
      { pid: 6800, comm: DESKTOP_COMM },
      { pid: 18875, comm: DESKTOP_COMM },
    ],
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  const res = runRefresh(sb);
  assert.ok(res.refreshed, 'desktop-app processes must not block the refresh');
  assert.match(res.log, /refresh completed and verified/);
  assert.strictEqual(res.state.authenticated, true);
});

test('refresh defers while a real standalone CLI session is running', (t) => {
  const sb = makeSandbox({
    expiresInMs: 60 * 60 * 1000,
    pids: [
      { pid: 3059, comm: DESKTOP_COMM },
      { pid: 33364, comm: 'claude' }, // a terminal `claude` session
    ],
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  const res = runRefresh(sb);
  assert.ok(!res.refreshed, 'a live CLI session owns the refresh; we must not race it');
  assert.match(res.log, /standalone claude CLI process\(es\) running/);
});

test('refresh happens anyway when the token is nearly dead and nobody renewed it', (t) => {
  const sb = makeSandbox({
    expiresInMs: 5 * 60 * 1000, // 5 min left
    expiresAfterRefreshMs: 8 * 60 * 60 * 1000,
    pids: [{ pid: 33364, comm: 'claude' }],
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  const res = runRefresh(sb);
  assert.ok(res.refreshed, 'an idle CLI session must not be allowed to starve the token forever');
  assert.match(res.log, /refreshing anyway/);
});

test('a failing refresh logs what the CLI actually said, with secrets masked', (t) => {
  // Sending the CLI's output to /dev/null is why dozens of "claude CLI exited 1"
  // lines across 2026-08-03/04 could never be explained after the fact.
  const sb = makeSandbox({
    expiresInMs: 60 * 60 * 1000,
    pids: [],
    cliExit: 1,
    cliOutput: 'API Error: connection refused sk-ant-oat01-SHOULDNOTAPPEAR',
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  const res = runRefresh(sb);
  assert.match(res.log, /CLI said:.*API Error: connection refused/);
  assert.ok(!res.log.includes('SHOULDNOTAPPEAR'), 'token-shaped text must be masked out of the log');
});

test('an emptied credentials entry stops retrying and makes no claim about the sign-in', (t) => {
  // The 2026-08-05 outage: the Keychain record still existed but had expiresAt 0
  // and no refresh token, so every hourly run burned a CLI call, failed, and
  // logged "will retry next cycle" — twenty times, to nobody.
  //
  // Since 2026-08-30 that same shape is normal: the readable entry carries an access
  // token with no refreshToken beside it while the CLI itself is signed in and working.
  // So the script says plainly that there is nothing here it can renew, and it must NOT
  // send Anthony to /login for a sign-in that isn't broken. `authenticated` is left null
  // — deliberately neither true nor false — so the dashboard makes no claim either way.
  const sb = makeSandbox({
    expiresInMs: -1000,
    refreshToken: '',
    pids: [],
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  const res = runRefresh(sb);
  assert.ok(!res.refreshed, 'a renewal without a refresh token cannot succeed; do not attempt it');
  assert.match(res.log, /no refresh token/);
  assert.ok(!/\/login/.test(res.log), 'must not tell Anthony to re-run /login when the sign-in is fine');
  assert.strictEqual(res.state.authenticated, null);
});

test('a fresh token clears a stale authenticated:false left by an earlier failure', (t) => {
  const sb = makeSandbox({
    expiresInMs: 7 * 60 * 60 * 1000, // plenty of life: nothing to do
    pids: [],
  });
  t.after(() => rmSync(sb.root, { recursive: true, force: true }));

  writeFileSync(
    join(sb.dataDir, 'claude-auth-state.json'),
    JSON.stringify({ authenticated: false, reason: 'OAuth session expired and could not be refreshed' }),
    'utf8'
  );

  const res = runRefresh(sb);
  assert.ok(!res.refreshed, 'a fresh token needs no refresh');
  assert.match(res.log, /token still fresh/);
  assert.strictEqual(
    res.state.authenticated,
    true,
    'a valid token must clear the stale failure the dashboard was reading'
  );
});

test('claude.collectLimits flags authRecoveryNeeded when it falls back to the snapshot', async (t) => {
  const { collectLimits } = await import('../collector/providers/claude.js');

  const tmp = mkdtempSync(join(os.tmpdir(), 'claude-fallback-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const snapshotPath = join(tmp, 'claude-ratelimits.json');
  const capturedAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  writeFileSync(
    snapshotPath,
    JSON.stringify({
      capturedAt,
      rate_limits: {
        five_hour: { used_percentage: 75, capturedAt },
        seven_day: { used_percentage: 42, capturedAt },
      },
    }),
    'utf8'
  );

  const logged = [];
  const result = await collectLimits({
    config: { claudeStatuslineFile: snapshotPath },
    log: (level, msg) => logged.push(`${level}:${msg}`),
    secrets: {
      // An already-expired token: collectLimitsViaOAuth throws "auth" before any network call.
      readKeychain: async () =>
        JSON.stringify({ claudeAiOauth: { accessToken: 'x', expiresAt: Date.now() - 1000 } }),
    },
  });

  assert.strictEqual(result.source, 'statusline_file');
  assert.strictEqual(
    result.authRecoveryNeeded,
    true,
    'the caller must be told to kickstart a token refresh, not just handed stale numbers'
  );
  assert.ok(
    logged.some((l) => l.startsWith('warn:') && l.includes('statusline snapshot')),
    'falling back must leave a trace in the log'
  );
});
