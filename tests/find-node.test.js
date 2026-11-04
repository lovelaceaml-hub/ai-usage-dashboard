// One shared way to find Node for the launchd scripts (2026-11-03 review, #14).
// Uses a fake home with fake node programs, never the real nvm folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SNIPPET = fileURLToPath(new URL('../scripts/lib/find-node.sh', import.meta.url));

function fakeNode(file, version) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\necho v${version}\n`, { mode: 0o755 });
}

function run(nvmVersions, pathNodeVersion) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'find-node-'));
  try {
    for (const v of nvmVersions) fakeNode(path.join(home, '.nvm/versions/node', `v${v}`, 'bin/node'), v);
    let searchPath = '/usr/bin:/bin';
    if (pathNodeVersion) {
      fakeNode(path.join(home, 'pathbin/node'), pathNodeVersion);
      searchPath = `${path.join(home, 'pathbin')}:${searchPath}`;
    }
    const r = spawnSync('/bin/bash', ['-c', `set -euo pipefail; source "${SNIPPET}"; if find_node; then echo "found:\${NODE_BIN#$HOME/}"; else echo "none:[\${NODE_BIN}]"; fi`], {
      env: { HOME: home, PATH: searchPath },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('find_node picks the newest nvm Node, comparing versions as numbers', () => {
  assert.equal(run(['22.9.0', '22.23.3', '24.18.0', '24.9.1']), 'found:.nvm/versions/node/v24.18.0/bin/node');
});

test('find_node skips versions under the floor, including the newest-looking old one', () => {
  assert.equal(run(['22.12.9', '22.13.0', '20.99.0']), 'found:.nvm/versions/node/v22.13.0/bin/node');
});

test('find_node falls back to PATH only when nvm has nothing suitable', () => {
  assert.equal(run(['20.1.0'], '23.0.0'), 'found:pathbin/node');
  assert.equal(run(['24.1.0'], '23.0.0'), 'found:.nvm/versions/node/v24.1.0/bin/node');
});

test('find_node reports nothing when no Node meets the floor', () => {
  assert.equal(run([], '22.12.0'), 'none:[]');
  assert.equal(run(['18.0.0']), 'none:[]');
});
