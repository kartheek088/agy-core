import test from 'node:test';
import assert from 'node:assert/strict';
import { grade, summarize } from '../benchmarks/cc-live.mjs';

test('CC scoring separates unsupported answers, omissions and transition errors', () => {
  const report = grade(JSON.stringify({ minParticipants: 3, adminChangesTab: false,
    transitions: { submitted: ['completed','changes_requested'], pending_approval: ['rejected','delivered'] } }));
  assert.equal(report.correct, 1);
  assert.equal(report.tableCorrect, true);
  assert.equal(report.missing.length, 6);
  assert.deepEqual(report.wrong, ['minParticipants']);
  assert.equal(grade('no result').invalidJSON, true);
  assert.throws(() => summarize(''));
  const step = { step_type: 'tool', tool_name: 'call_mcp_tool', state: 'DONE', step_index: 1,
    tool_info: { parameters: { ServerName: 'agy-core', ToolName: 'agy_investigate' } } };
  const events = [{ init: { model: 'gemini-4-hydrogen-medium' } }, { step_update: step }, { step_update: step },
    { result: { status: 'SUCCESS', usage: { total_tokens: 123 }, response: '{}' } }];
  const result = summarize(events.map(e => JSON.stringify(e)).join('\n'));
  assert.deepEqual(result.mcpCalls, ['agy_investigate']);
  assert.equal(result.tokens, 123);
});
