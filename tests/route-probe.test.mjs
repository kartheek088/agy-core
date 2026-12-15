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

import { realTasks } from '../benchmarks/real-tasks.mjs';
import { score } from '../benchmarks/cc-pairs.mjs';
import { route } from '../scripts/route.mjs';
import { select } from '../scripts/pre-invocation.mjs';

test('real prompts trigger investigation and score unknown actions and facts separately',()=>{
  for (const task of realTasks) {
    probe((mode,prompt,grade,fixture)=>{
      assert.equal(select(prompt),'investigate');
      assert.equal(fixture,task[6]);
    },'automatic',task);
    const code=task[3].map(pair=>{
      const [s,a]=pair.split(' ');
      return "status==='"+s+"' && action==='"+a+"'";
    }).join(' || ');
    const result=score(task,JSON.stringify({code,facts:task[5]}));
    assert.equal(result.solved,true);
    assert.equal(result.cases,task===realTasks[0]?90:128);
    assert.deepEqual(result.wrong,[]);
    assert.equal(score(task,JSON.stringify({code:code+" || action==='unknown'"})).solved,false);
  }
});

test('routing answer key agrees with route under adapter constraints',()=>{
  const task=realTasks[1];
  for (const intent of task[7]) {
    const r=route({intent,knownPaths:true,files:1,independent:2,tools:{reviewer:false,orchestration:false}});
    const expected=[r.mode,r.skill && 'skill',r.review!=='as-needed' && 'reviewer',r.delegation.agents && 'delegate'].filter(Boolean);
    assert.deepEqual(task[3].filter(x=>x.startsWith(intent+' ')),expected.map(a=>intent+' '+a));
  }
});
