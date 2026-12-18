import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guidance, select } from '../scripts/pre-invocation.mjs';
import { createFixture } from '../benchmarks/repository.mjs';

test('routing selects structural work without pushing simple work through MCP',()=>{
  assert.equal(select('Trace the active entry point across modules'),'investigate');
  assert.equal(select('Fix API and database schema mismatch'),'investigate');
  assert.equal(select('Find all callers of validateCart'),'trace');
  for(const text of ['Fix a typo in main.js','Inspect only the checked-in SQL migrations','Trace callers without MCP','Audit the UI','No tools, trace callers']) assert.equal(select(text),null);
});

test('hook uses only managed auto projects and never reflects prompt text',t=>{
  const home=mkdtempSync(join(tmpdir(),'routing-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const root=join(home,'shop');
  createFixture(root,{'src/app.js':'export const id=1;'});
  const event={hookEventName:'PreInvocation',invocationNum:0,workspacePaths:[join(root,'src')],lastUserInput:'Trace callers of confidentialIdentifier'};
  assert.deepEqual(guidance(event,home),{});
  mkdirSync(join(home,'.gemini/config'),{recursive:true});
  const configure=disabled=>writeFileSync(join(home,'.gemini/config/mcp_config.json'),JSON.stringify({mcpServers:{'agy-core':{args:['server.mjs','--auto'],disabled}}}));
  configure(true);
  assert.deepEqual(guidance(event,home),{});
  configure(false);
  for(const options of [{invocationNum:1},{workspacePaths:[home]},{workspacePaths:[root,home]},{rootConversationId:'other'}])
    assert.deepEqual(guidance({...event,...options},home),{});
  const script=fileURLToPath(new URL('../scripts/pre-invocation.mjs',import.meta.url));
  for(const input of [JSON.stringify(event),'bad json','a'.repeat(70000)]){
    const result=spawnSync(process.execPath,[script],{input,env:{HOME:home},encoding:'utf8'});
    assert.equal(result.status,0);
    assert.doesNotMatch(result.stdout,/confidentialIdentifier/);
    if(input.startsWith('{')) assert.match(JSON.parse(result.stdout).injectSteps[0].systemMessage.systemMessage,/agy_trace/);
    else assert.deepEqual(JSON.parse(result.stdout),{});
  }
});

test('workflow routing and user restrictions',()=>{
  for(const p of ['Fix checkout','Integrate Brevo for order confirmation emails','OTP not working','Debug failed login'])
    assert.equal(select(p),'investigate');
  for(const p of ['Fix a checkout typo','Fix checkout without tools','Fix checkout single file','Do not read files, fix login'])
    assert.equal(select(p),null);
});
