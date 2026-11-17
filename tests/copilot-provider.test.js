import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBilling } from '../collector/providers/copilot.js';
const now = new Date('2026-11-16T23:00:00Z');
const config = { includedCredits: 7000, allowanceVerifiedMonth: '2026-11' };
const report = (q) => ({ timePeriod: { year: 2026, month: 11 }, usageItems: [{product:'Copilot AI Credits',unitType:'ai-credits',grossQuantity:q,netQuantity:0}] });
test('Copilot uses gross credits including included usage, not net charges', () => {
  const p = parseBilling(report(49),config,now);
  assert.equal(p.meta.creditUsage.remaining,6951);
  assert.equal(p.windows[0].resetsAt,'2026-12-01T00:00:00.000Z');
  assert.ok(Math.abs(p.windows[0].utilization-0.7)<0.00001);
});
test('missing or expired allowance never invents a balance or percentage', () => {
  const p = parseBilling(report(49),{},now); assert.deepEqual(p.windows,[]);assert.equal(p.meta.creditUsage.remaining,null);
  assert.deepEqual(parseBilling({...report(49),timePeriod:{year:2026,month:12}},config,new Date('2026-12-01')).windows,[]);
});
test('rejects malformed reports, values and mismatched period', () => {
  for (const q of [null,'49',-1,NaN,Infinity]) assert.throws(()=>parseBilling(report(q),config,now));
  assert.throws(()=>parseBilling({},config,now));
  assert.throws(()=>parseBilling({...report(2),timePeriod:{year:2025}},config,now));
});
test('empty report is zero consumption, unrelated credit products excluded', () => {
  const body=report(10);body.usageItems.push({product:'Other',unitType:'credits',grossQuantity:100});
  assert.equal(parseBilling(body,config,now).meta.creditUsage.used,10);
  assert.equal(parseBilling({usageItems:[]},config,now).meta.creditUsage.used,0);
});

test('billing errors expose connection state, never credential-bearing diagnostics', async () => {
  const {billingError} = await import('../collector/providers/copilot.js');
  const auth=billingError('HTTP 404 user scope missing'); assert.equal(auth.kind,'auth');assert.match(auth.message,/Connect billing/);
  assert.equal(billingError('HTTP 429').retryAfterSec,600);
  assert.equal(billingError('private diagnostic').message,'GitHub billing is unavailable');
});

test('malformed items and unknown Copilot units cannot look like unused allowance', () => {
  for (const item of [null, {}, {product:'Copilot',unitType:'requests',grossQuantity:3}]) {
    assert.throws(() => parseBilling({usageItems:[item]},config,now));
  }
  assert.throws(() => parseBilling({usageItems:[...report(Number.MAX_VALUE).usageItems,...report(Number.MAX_VALUE).usageItems]},config,now));
});
test('consumption above the included allowance has zero remaining credits', () => {
  const result=parseBilling(report(7100),config,now);
  assert.equal(result.meta.creditUsage.remaining,0);
  assert.equal(result.windows[0].utilization,100);
});
