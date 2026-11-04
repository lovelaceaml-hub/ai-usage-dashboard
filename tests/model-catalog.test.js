import test from 'node:test';
import assert from 'node:assert';
import { CODEX_MODEL_CATALOG, formatModelName } from '../collector/lib/model-catalog.js';

test('model catalog uses the standard independent Codex labels and order', () => {
  assert.deepStrictEqual(
    CODEX_MODEL_CATALOG.map((entry) => [entry.id, entry.label]),
    [
      ['gpt-6-luna', 'GPT-6 Luna'],
      ['gpt-6.1-sol', 'GPT-6.1 Sol'],
      ['gpt-6-astra', 'GPT-6 Astra'],
      ['gpt-5.6-sol', 'GPT-5.6 Sol'],
      ['gpt-5.6-terra', 'GPT-5.6 Terra'],
      ['gpt-5.6-luna', 'GPT-5.6 Luna'],
      ['gpt-5.5', 'GPT-5.5'],
      ['gpt-5.4-mini', 'GPT-5.4 Mini'],
      ['gpt-5.3-codex-spark', 'GPT-5.3 Codex Spark'],
      ['codex-auto-review', 'Internal auto review'],
    ]
  );
  assert.strictEqual(formatModelName('gpt-6.1-sol'), 'GPT-6.1 Sol');
  assert.strictEqual(formatModelName('gpt-5.6-sol'), 'GPT-5.6 Sol');
  assert.strictEqual(formatModelName('gpt-5.5'), 'GPT-5.5');
  assert.strictEqual(formatModelName('gpt-5.4-mini'), 'GPT-5.4 Mini');
  assert.strictEqual(formatModelName('gpt-5.3-codex-spark'), 'GPT-5.3 Codex Spark');
  assert.strictEqual(formatModelName('codex-auto-review'), 'Internal auto review');
});

test('model catalog keeps an unknown raw id independent instead of calling it Other', () => {
  assert.strictEqual(formatModelName('gpt-6-future'), 'GPT-6 Future');
  assert.strictEqual(formatModelName('unknown'), 'Unknown model');
});

test('the dashboard mirror of the Codex catalog matches the collector catalog', async () => {
  const dashboard = await import('../dashboard/lib.js');
  assert.deepStrictEqual(
    dashboard.CODEX_MODEL_CATALOG.map((e) => [e.id, e.label]),
    CODEX_MODEL_CATALOG.map((e) => [e.id, e.label])
  );
});
