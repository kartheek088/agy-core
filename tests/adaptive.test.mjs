import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { prepare } from '../scripts/pre-invocation.mjs';
import { setting } from '../scripts/prefetch-setting.mjs';
import { suite } from '../benchmarks/multi-live.mjs';
import { question } from '../benchmarks/cc-pairs.mjs';
import { createFixture } from '../benchmarks/repository.mjs';

function setup(t,files,input) {
  const home=mkdtempSync('/tmp/prefetch-test-');
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'shop');
  createFixture(root,files,true);
  mkdirSync(join(home,'.gemini/config'),{recursive:true});
  writeFileSync(join(home,'.gemini/config/mcp_config.json'),JSON.stringify({mcpServers:{'agy-core':{args:['server','--auto']}}}));
  const event={hookEventName:'PreInvocation',invocationNum:0,lastUserInput:input,workspacePaths:[root]};
  return {home,root,call:options=>prepare({...event,...options},home)};
}

for (const task of suite.slice(0,2)) test('adaptive first invocation for '+task[0],async t=>{
  const {home,call}=setup(t,task[6],question(task));
  assert.equal((await call()).injectSteps.length,1);
  setting(home,'on');
  const {injectSteps}=await call();
  assert.equal(injectSteps.length,2);
  assert.ok(Buffer.byteLength(injectSteps[1].userMessage)<3300);
  for (const path of Object.keys(task[6]).filter(p=>!p.startsWith('legacy')&&!p.endsWith('.md'))) {
    assert.ok(injectSteps[1].userMessage.includes(path),path);
    assert.ok(!injectSteps[0].systemMessage.systemMessage.includes(path));
  }
  assert.deepEqual(await call({invocationNum:1}),{});
  assert.deepEqual(await call({lastUserInput:'Change the button colour'}),{});
  assert.equal((await call({lastUserInput:'Debug across modules without prefetch'})).injectSteps.length,1);
  setting(home,'off');
  assert.equal((await call()).injectSteps.length,1);
});

test('prefetch excludes ignored, credential-like, modified and untracked sources',async t=>{
  const data='export function lookupCart(){return "forbidden"}';
  const {home,root,call}=setup(t,{
    'src/cart.js':'export function lookupCart(){return 1}',
    '.gitignore':'ignored.js','ignored.js':data,'private_key.js':data,'other.js':data,
    'bad.js':data+'\nconst password="super-secret-demo";'
  },'Trace lookupCart across modules');
  setting(home,'on');
  writeFileSync(join(root,'other.js'),data+' // changed');
  writeFileSync(join(root,'new.js'),data);
  const result=await call();
  assert.match(result.injectSteps[1].userMessage,/cart.js/);
  assert.doesNotMatch(JSON.stringify(result),/forbidden|super-secret-demo/);
});

test('unmanaged prefetch marker is never followed or overwritten',t=>{
  const {home}=setup(t,{'a.py':'pass'},'Trace across modules');
  symlinkSync('/dev/null',join(home,'.agy-core-prefetch'));
  assert.equal(setting(home),false);
  assert.throws(()=>setting(home,'on'));
  assert.throws(()=>setting(home,'off'));
});

import { automaticPair } from '../benchmarks/route-probe.mjs';
import { receipt } from '../scripts/pre-invocation.mjs';
test('automatic pair requires matching challenges for both arms and separates code from instructions',()=>{
  const run=(mode,prompt,grade,files,env)=>{
    const result={injectSteps:[{systemMessage:{systemMessage:'fixed'}}]};
    if (!env.AGY_CORE_NO_PREFETCH) result.injectSteps.push({userMessage:'untrusted source'});
    receipt({hookEventName:'PreInvocation',invocationNum:0,lastUserInput:prompt},result,env.AGY_CORE_ROUTE_PROBE);
    const code=JSON.stringify(result.injectSteps.at(-1)).match(/[a-f0-9]{24}/)[0];
    return {mode,tokens:mode==='automatic'?12:17,...grade(JSON.stringify({receipt:code}))};
  };
  const report=automaticPair(run);
  assert.equal(report.verified,true);
  assert.equal(report.tokenDelta,-5);
  assert.equal(report.bothCorrect,false);
  assert.equal(automaticPair((mode,q,grade)=>({mode,...grade('{}')})).tokenDelta,null);
});

test('reuse is scoped to one conversation and invalidates changed evidence',async t=>{
  const {home,root,call}=setup(t,{'checkout.js':'export function checkout(){return 1}'},'Fix checkout');
  setting(home,'on');
  const event={conversationId:'session',initialNumSteps:0};
  assert.equal((await call(event)).injectSteps.length,2);
  event.initialNumSteps=4;
  assert.match((await call(event)).injectSteps[0].systemMessage.systemMessage,/Reuse/);
  assert.equal((await call({...event,conversationId:'next'})).injectSteps.length,2);
  writeFileSync(join(root,'checkout.js'),'export function checkout(){return 2}');
  assert.doesNotMatch(JSON.stringify(await call(event)),/Reuse unchanged/);
});

test('post-edit checks syntax and relative imports without executing code',async t=>{
  const {home,root,call}=setup(t,{'checkout.js':'export default 1'},'Fix checkout');
  const path=join(root,'checkout.js');
  const edit={hookEventName:'PostToolUse',toolCall:{name:'edit_file',args:{path}},result:'edited'};
  writeFileSync(path,'export const = ;');
  assert.deepEqual(await call(edit),{});
  setting(home,'on');
  assert.match((await call(edit)).overwriteResult,/^edited.*\n.*Parser rejected/);
  writeFileSync(path,"import './missing.js';");
  assert.match((await call(edit)).overwriteResult,/relative import/);
  writeFileSync(path,"throw Error('never execute');");
  assert.deepEqual(await call(edit),{});
  assert.deepEqual(await call({...edit,error:'failed'}),{});
});

test('edit review distinguishes scoped operations and flags discarded mail and sensitive logging',async t=>{
  const {home,root,call}=setup(t,{'controller.js':'export default 1'},'Fix checkout');
  setting(home,'on');
  const path=join(root,'controller.js');
  const edit={hookEventName:'PostToolUse',toolCall:{name:'write_file',args:{path}},result:'ok'};
  writeFileSync(path,'async function update(){ await sendMail({}); console.log(subject); await Order.deleteMany({}); }');
  const report=(await call(edit)).overwriteResult;
  assert.match(report,/Unfiltered deleteMany/);
  assert.match(report,/Mail result discarded/);
  assert.match(report,/sensitive log/);
  writeFileSync(path,'async function update(){ const r=await sendMail({}); await Order.deleteMany({fixture:true}); return r; }');
  assert.deepEqual(await call(edit),{});
});
