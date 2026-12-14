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

import { suite } from '../benchmarks/multi-live.mjs';
import { question } from '../benchmarks/cc-pairs.mjs';
test('multi-project live cases enforce alias ordering and reject stale rules',()=>{
  const answers=[
    "(status === 'ready' && (action === 'send' || action === 'release')) || (status === 'held' && action === 'release') || (status === 'sent' && action === 'recall') || ((status === 'ready' || status === 'draft' || status === 'returned') && action === 'cancel')",
    "((status === 'open' || status === 'failed') && (action === 'charge' || action === 'retry')) || ((status === 'review' || status === 'open') && (action === 'void' || action === 'cancel')) || (status === 'settled' && action === 'refund')"
  ];
  for (const [i,code] of answers.entries()) {
    const task=suite[i];
    assert.match(question(task),/active entry point/);
    const grade=expr=>score(task,JSON.stringify({code:expr,facts:task[5]}));
    assert.equal(grade(code).solved,true);
    assert.equal(grade(code+" || action === 'unknown'").solved,false);
    assert.equal(grade(code).cases,[36,42][i]);
  }
  assert.match(question(suite[2]),/SQL migrations/);
});

test('live diagnostics separate schema, spill and repeated reads without disclosing source',()=>{
  const paths=['/home/x/antigravity-cli/mcp/agy-core/agy_trace.json','/tmp/.system_generated/steps/1/output.txt','private.js','private.js'];
  const events=[{init:{model:'gemini-4-hydrogen-medium',cwd:'/repo'}},
    ...paths.map((Path,step_index)=>({step_update:{step_index,state:'DONE',step_type:'tool',tool_name:'read_file',tool_info:{parameters:{Path},output:'1 lines, 321 bytes'}}})),
    {result:{usage:{total_tokens:300},status:'SUCCESS',response:'{}'}}];
  const row=summarize(events.map(e=>JSON.stringify(e)).join('\n'));
  assert.equal(row.metrics.schemaBytes,321);
  assert.equal(row.metrics.projectReads,2);
  assert.equal(row.metrics.outputReads,1);
  assert.equal(row.metrics.repeatedReadRequests,1);
  assert.doesNotMatch(JSON.stringify(row),/private.js|abc/);
});
