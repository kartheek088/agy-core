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

import { tasks, score } from '../benchmarks/cc-pairs.mjs';
test('CC predicates cover every state, unknown actions and factual omissions', () => {
  for (const task of tasks) {
    const code=task[3].map(pair=>{
      const [status,action]=pair.split(' ');
      return `(status === '${status}' && action === '${action}')`;
    }).join(' || ');
    const result=score(task,JSON.stringify({code,facts:task[5]}));
    assert.equal(result.solved,true);
    assert.deepEqual(result.wrong,[]);
    assert.equal(score(task,JSON.stringify({code:code+' || process.exit()'})).valid,false);
    const bad=score(task,JSON.stringify({code:"action !== 'unknown'",facts:[false]}));
    assert.equal(bad.solved,false);
    assert.deepEqual(bad.wrong,[1]);
    assert.deepEqual(bad.missing,[2,3,4]);
  }
});
