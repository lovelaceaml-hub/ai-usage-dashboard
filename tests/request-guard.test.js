// The one shared copy of the request checks (2026-11-03 review, #2).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allowedHosts, checkMutationGuard, checkReadGuard } from '../collector/lib/request-guard.js';

const fakeReq = (headers, localPort) => ({ headers, socket: { localPort } });

test('allowedHosts: loopback names, the Tailscale name with and without port, and extras', () => {
  const hosts = allowedHosts({ port: 8990, lanePlanner: { allowedHosts: ['Phone.Example:8990', '', 7] } });
  for (const h of ['127.0.0.1:8990', 'localhost:8990', '[::1]:8990', 'anthonys-macbook-pro.tailb0b3c2.ts.net', 'anthonys-macbook-pro.tailb0b3c2.ts.net:8990', 'phone.example:8990']) {
    assert.ok(hosts.has(h), h);
  }
  assert.equal(hosts.size, 6, 'non-string and empty extras are ignored');
});

test('allowedHosts: the Tailscale name comes from config when set, and req adds its own port', () => {
  const hosts = allowedHosts({ port: 8990, tailscaleHost: 'other.ts.net' }, fakeReq({}, 4321));
  assert.ok(hosts.has('other.ts.net:8990'));
  assert.ok(hosts.has('127.0.0.1:4321'));
  assert.ok(!hosts.has('anthonys-macbook-pro.tailb0b3c2.ts.net'));
  assert.ok(allowedHosts(null).has('127.0.0.1:8990'), 'no config falls back to the default port');
});

test('checkReadGuard: foreign and missing Host and cross-site are refused', () => {
  const hosts = allowedHosts({ port: 8990 });
  assert.equal(checkReadGuard(fakeReq({ host: 'LOCALHOST:8990' }), hosts), null);
  assert.equal(checkReadGuard(fakeReq({ host: 'evil.example' }), hosts), 'host not allowed');
  assert.equal(checkReadGuard(fakeReq({}), hosts), 'host not allowed');
  assert.equal(checkReadGuard(fakeReq({ host: '127.0.0.1:8990', 'sec-fetch-site': 'cross-site' }), hosts), 'cross-site request blocked');
});

test('checkMutationGuard: every condition has to hold', () => {
  const hosts = allowedHosts({ port: 8990 });
  const ok = { host: '127.0.0.1:8990', 'content-type': 'application/json; charset=utf-8', 'x-lane-planner': '1', origin: 'http://127.0.0.1:8990' };
  assert.equal(checkMutationGuard(fakeReq(ok), hosts), null);
  assert.match(checkMutationGuard(fakeReq({ ...ok, 'content-type': 'text/plain' }), hosts), /content-type/);
  assert.match(checkMutationGuard(fakeReq({ ...ok, 'x-lane-planner': undefined }), hosts), /X-Lane-Planner/);
  assert.equal(checkMutationGuard(fakeReq({ ...ok, host: 'evil.example' }), hosts), 'host not allowed');
  assert.equal(checkMutationGuard(fakeReq({ ...ok, origin: 'http://evil.example' }), hosts), 'origin does not match host');
  assert.equal(checkMutationGuard(fakeReq({ ...ok, origin: 'not a url' }), hosts), 'invalid origin header');
  assert.equal(checkMutationGuard(fakeReq({ ...ok, 'sec-fetch-site': 'cross-site' }), hosts), 'cross-site request blocked');
});

test('the Host allowlist and guards have no second copy', () => {
  for (const file of ['collector/results/api.js', 'collector/lib/lane-planner-api.js', 'collector/lib/http-server.js']) {
    const src = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /ts\.net'/, `${file} hard-codes the Tailscale name`);
    assert.doesNotMatch(src, /function (checkReadGuard|checkMutationGuard|sendJson|readJsonBody)\b/, `${file} has its own copy`);
  }
});
