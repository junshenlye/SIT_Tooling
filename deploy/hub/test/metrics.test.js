import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMetrics } from '../metrics.js';

test('times successes, tool errors and thrown errors', async () => {
  const m = createMetrics();
  const labels = { system: 'rbs', tool: 'rbs_find' };
  const good = result => !result.isError;
  assert.deepEqual(await m.timed('sit_tool', labels, async () => ({ a: 1 }), good), { a: 1 });
  await m.timed('sit_tool', labels, async () => ({ isError: true }), good);
  await assert.rejects(m.timed('sit_tool', labels, async () => { throw new Error('down'); }, good));
  const text = m.render();
  assert.match(text, /sit_tool_total\{system="rbs",tool="rbs_find",outcome="ok"\} 1/);
  assert.match(text, /sit_tool_total\{system="rbs",tool="rbs_find",outcome="error"\} 2/);
  assert.match(text, /sit_tool_duration_seconds_count\{system="rbs",tool="rbs_find"\} 3/);
});

test('buckets are cumulative', () => {
  const m = createMetrics();
  m.observe('x', { system: 'rbs' }, 0.3, true);
  assert.match(m.render(), /le="0.25"\} 0/);
  assert.match(m.render(), /le="0.5"\} 1/);
  assert.match(m.render(), /le="90"\} 1/);
});

test('a label supplied by a caller cannot inject text', () => {
  const m = createMetrics();
  m.observe('x', { tool: 'bad"} 1\nfake' }, 1, true);
  assert.match(m.render(), /tool="other"/);
  assert.doesNotMatch(m.render(), /fake/);
});
