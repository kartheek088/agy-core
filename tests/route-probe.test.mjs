import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { receipt } from '../scripts/pre-invocation.mjs';
import { probe,inspectReceipt } from '../benchmarks/route-probe.mjs';
import { summarize } from '../benchmarks/cc-live.mjs';

test('routing receipt separates hook execution, delivery and adoption',()=>{
  let directory;
  const result=probe((mode,prompt,grade,fixture,env)=>{
    directory=env.AGY_CORE_ROUTE_PROBE;
    assert.equal(mode,'natural');
    assert.ok(fixture['app.js']);
    assert.equal(inspectReceipt(directory,'').hook,'unobserved');
    const event={lastUserInput:prompt,hookEventName:'PreInvocation',invocationNum:0};
    const output={injectSteps:[{systemMessage:{systemMessage:'test'}}]};
    receipt(event,output,directory);
    const code=output.injectSteps[0].systemMessage.systemMessage.match(/[a-f0-9]{24}/)[0];
    assert.ok(!prompt.includes(code));
    const record=readFileSync(join(directory,'receipt.json'),'utf8');
    assert.ok(!record.includes(prompt) && !record.includes(code));
    assert.equal(grade('{}').routing.delivery,'unknown');
    const answer=grade(JSON.stringify({receipt:code}));
    assert.ok(!JSON.stringify(answer).includes(code));
    return answer;
  });
  assert.equal(result.routing.delivery,'confirmed');
  assert.equal(result.routing.classified,'investigate');
  assert.equal(existsSync(directory),false);
});

test('skipped and interrupted probes clean up and never assert delivery',()=>{
  let directory;
  assert.throws(()=>probe((mode,prompt,grade,fixture,env)=>{
    directory=env.AGY_CORE_ROUTE_PROBE;
    receipt({lastUserInput:prompt},{},directory);
    assert.equal(grade('{}').routing.hook,'skipped');
    assert.equal(grade('{}').routing.delivery,'unknown');
    throw Error('interrupted');
  }),/interrupted/);
  assert.equal(existsSync(directory),false);
});

test('AGY reported usage fields remain separate and missing counters stay unknown',()=>{
  const usage={input_tokens:100,output_tokens:6,thinking_tokens:4,total_tokens:106};
  const report=summarize([{init:{model:'gemini-4-hydrogen-medium'}},{result:{status:'SUCCESS',usage,response:'{}'}}].map(x=>JSON.stringify(x)).join('\n'));
  assert.deepEqual(report.usage,{...usage,cache_read_tokens:null});
  assert.equal(report.tokens,106);
});
