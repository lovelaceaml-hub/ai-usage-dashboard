// The refresh script and the collector share one Keychain dump parser and ranking
// (2026-11-03 review, #8). Fixture dumps only: nothing here touches the real Keychain.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseKeychainDump } from '../collector/lib/keychain-dump.js';

const SERVICE = 'Claude Code-credentials';
const block = (svce, acct) => `keychain: "/fake.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>=${acct === null ? '<NULL>' : `"${acct}"`}\n    "svce"<blob>="${svce}"\n`;
const DUMP = [
  block(SERVICE, 'unknown'),
  block(`${SERVICE}-abc123`, 'anthony'),
  block('Other service', 'anthony'),
  block(SERVICE, 'anthony'),
  block(SERVICE, 'anthony'),
  block(SERVICE, 'has space'),
  block(SERVICE, null),
].join('');

test('parseKeychainDump pairs service and account per block, by prefix, without duplicates', () => {
  assert.deepEqual(parseKeychainDump(DUMP, SERVICE), [
    { service: SERVICE, account: 'unknown' },
    { service: `${SERVICE}-abc123`, account: 'anthony' },
    { service: SERVICE, account: 'anthony' },
    { service: SERVICE, account: 'has space' },
    { service: SERVICE, account: null },
  ]);
  assert.deepEqual(parseKeychainDump('keychain: "x"\n    "svce"<blob>="a\\"b"\n', 'a"'), [{ service: 'a"b', account: null }]);
});

function candidates(args, input = DUMP) {
  const script = fileURLToPath(new URL('../scripts/keychain-candidates.mjs', import.meta.url));
  return spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8' });
}

test('keychain-candidates: exact service only, the user first, unsafe and empty accounts dropped', () => {
  const run = candidates([SERVICE, 'anthony']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'anthony\nunknown');
});

test('keychain-candidates: no match prints nothing, a missing service is a usage error', () => {
  assert.equal(candidates(['No such service', 'anthony']).stdout, '');
  assert.equal(candidates([]).status, 2);
});

test('refresh-claude-auth.sh uses the shared script, with no inline dump parser left', () => {
  const sh = fs.readFileSync(new URL('../scripts/refresh-claude-auth.sh', import.meta.url), 'utf8');
  assert.match(sh, /keychain-candidates\.mjs/);
  assert.doesNotMatch(sh, /svce/);
});
