import test from 'node:test';
import assert from 'node:assert/strict';
import { tasks, promptFor } from '../benchmarks/development.mjs';
import { arm, evaluate, summary } from '../benchmarks/compare.mjs';
import { select } from '../scripts/pre-invocation.mjs';
import { score } from '../benchmarks/cc-pairs.mjs';

test('five fixtures score valid code, critical negative cases and missing facts',()=>{
  for (const [i,t] of tasks.entries()) {
    assert.equal(select(promptFor(t)),'investigate');
    const code=t[3].map(pair=>{
      const [s,a]=pair.split(' ');
      return "status==='"+s+"' && action==='"+a+"'";
    }).join(' || ');
    const r=evaluate('core',t,{},(mode,q,grade)=>grade(JSON.stringify({code,facts:t[5]})));
    assert.equal(r.cases,[20,105,25,42,90][i]);
    assert.equal(r.solved,true);
    assert.equal(r.contextDelivered,false);
    assert.equal(score(t,JSON.stringify({code:code+" || action==='unknown'"})).solved,false);
    assert.equal(score(t,'{}').missing.length,4);
    assert.equal(score(t,JSON.stringify({code:'process.exit()'})).valid,false);
  }
});

test('both registrations recover after errors or contaminated controls',()=>{
  const states={plugin:true,mcp:true};
  const config={check:on=>assert.deepEqual(states,{plugin:on,mcp:on}),change:(k,v)=>states[k]=v};
  for (const run of [()=>{throw Error('interrupted')},()=>({mcpCalls:['agy_map']}),()=>({mcpCalls:[],routing:{hook:'skipped'}})]) {
    assert.throws(()=>arm('stock',run,config));
    config.check(true);
  }
  config.change=(k,v)=>{states[k]=v;if(k==='mcp' && !v)throw Error('partial change');};
  assert.throws(()=>arm('stock',()=>{},config));
  config.check(true);
});

test('summary includes unsuccessful adoption, zero baseline errors and quality regressions',()=>{
  const row={task:'x',round:1,mcpCalls:[],solved:true,wrong:[],missing:[],valid:true,cases:10,passed:10,tokens:100};
  const a={...row,mode:'stock'}, b={...row,mode:'core',tokens:80,passed:8,solved:false};
  const r=summary([b,a]);
  assert.equal(r.wrongFactReductionPct,null);
  assert.equal(r.adoptionPct,0);
  assert.equal(r.regressions.length,1);
  assert.throws(()=>summary([a]));
  assert.equal(summary([{...a,wrong:[1]}, {...b,contextDelivered:true}]).wrongFactReductionPct,100);
});
