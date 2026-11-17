// Personal Copilot billing, through the user's existing gh keyring login.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProviderError } from '../lib/provider-error.js';
const exec = promisify(execFile);

export function parseBilling(body, config = {}, now = new Date()) {
  if (!Array.isArray(body?.usageItems)) throw new ProviderError('format', 'Copilot billing returned an invalid report');
  const period = now.toISOString().slice(0, 7);
  if (body.timePeriod?.year != null && Number(body.timePeriod.year) !== now.getUTCFullYear()) throw new ProviderError('format', 'Copilot report is for another year');
  if (body.timePeriod?.month != null && Number(body.timePeriod.month) !== now.getUTCMonth() + 1) throw new ProviderError('format', 'Copilot report is for another month');
  let used = 0;
  for (const item of body.usageItems) {
    if (!item || typeof item !== 'object' || typeof item.product !== 'string' || typeof item.unitType !== 'string') throw new ProviderError('format', 'Copilot report contains an invalid usage item');
    if (!/copilot/i.test(item.product + ' ' + (item.sku || ''))) continue;
    if (!/^(ai-credits|credits)$/i.test(item.unitType)) throw new ProviderError('format', 'Copilot report uses an unknown credit unit');
    if (typeof item.grossQuantity !== 'number' || !Number.isFinite(item.grossQuantity) || item.grossQuantity < 0) throw new ProviderError('format', 'Copilot report contains an invalid credit quantity');
    used += item.grossQuantity;
    if (!Number.isFinite(used)) throw new ProviderError('format', 'Copilot report contains an invalid credit total');
  }
  const verified = config.allowanceVerifiedMonth === period && Number.isFinite(config.includedCredits) && config.includedCredits > 0;
  const allowance = verified ? config.includedCredits : null;
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  return {
    windows: verified ? [{ key: 'monthly_credits', label: 'Monthly credits', utilization: Math.min(100, used / allowance * 100), resetsAt }] : [],
    meta: { plan: config.plan || null, creditUsage: { used, allowance, remaining: verified ? Math.max(0, allowance - used) : null, period, resetsAt, allowanceVerifiedAt: config.allowanceVerifiedAt || null }, hint: verified ? null : 'Verify the current included allowance in GitHub billing. Credit consumption is available.' },
    source: 'github_billing_api',
  };
}

export function billingError(diagnostic) {
  if (/401|403|404|scope|auth login/i.test(diagnostic)) return new ProviderError('auth', 'Connect billing: authorize GitHub account usage access');
  if (/429/.test(diagnostic)) return new ProviderError('rate_limited', 'GitHub billing is rate limited', { retryAfterSec: 600 });
  return new ProviderError('network', 'GitHub billing is unavailable');
}

export async function collectLimits(ctx) {
  const c = ctx.config?.providers?.copilot || {};
  if (!/^[a-zA-Z0-9-]+$/.test(c.username || '')) throw new ProviderError('format', 'Set the Copilot account name');
  const now = new Date();
  const endpoint = `/users/${c.username}/settings/billing/ai_credit/usage?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`;
  let stdout;
  try {
    ({ stdout } = await exec(c.ghPath || '/Users/anthony/.local/bin/gh', ['api', endpoint, '-H', 'X-GitHub-Api-Version: 2026-03-10'], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 }));
  } catch (err) {
    const diagnostic = String(err.stderr || '');
    throw billingError(diagnostic);
  }
  let body;
  try { body = JSON.parse(stdout); } catch { throw new ProviderError('format', 'Copilot billing returned invalid JSON'); }
  return parseBilling(body, c, now);
}
export async function collectEvents(_ctx, cursors) { return { events: [], cursors: cursors || {} }; }
