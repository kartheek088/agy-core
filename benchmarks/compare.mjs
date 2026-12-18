import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { setImmediate as tick } from 'node:timers/promises';
import { setting } from '../scripts/prefetch-setting.mjs';
import { inspectReceipt } from './route-probe.mjs';
import { score } from './cc-pairs.mjs';
import { run } from './cc-live.mjs';
import { tasks, snapshots, materialize, promptFor } from './development.mjs';

function agy(...args) {
  return execFileSync('agy',args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});
}
function check(on) {
  const plugin=JSON.parse(agy('plugin','list','--json')).find(x=>x.name==='agy-core');
  const line=agy('mcp','list').split('\n').find(l=>/^agy-core\s/.test(l));
  if (plugin?.enabled!==on || plugin.version!=='0.10.0' ||
      line?.split(/\s+/)[2] !== (on?'enabled':'disabled') || !/--auto\s*$/.test(line))
    throw Error('Expected managed v0.10.0 plugin and automatic MCP '+(on?'enabled':'disabled')+'.');
}
const profile={check,change:(kind,on)=>agy(kind,on?'enable':'disable','agy-core')};

export function arm(mode,execute,config=profile) {
  config.check(true);
  if (mode==='core') return execute();
  try {
    config.change('plugin',false);
    config.change('mcp',false);
    config.check(false);
    const result=execute();
    if (result.mcpCalls.length || result.routing.hook!=='unobserved') throw Error('Stock run contained AGY-Core activity.');
    return result;
  } finally {
    try { config.change('mcp',true); } finally { config.change('plugin',true); }
    config.check(true);
  }
}

export function evaluate(mode,task,files,execute=run) {
  const dir=mkdtempSync('/tmp/agy-route-');
  try {
    return execute(mode,promptFor(task),response=>{
      const grade=score(task,response);
      const routing=inspectReceipt(dir,response);
      const adopted=routing.delivery==='confirmed' && routing.sourceBytes>0;
      return {...grade,routing,contextDelivered:adopted};
    },files,{...process.env,AGY_CORE_ROUTE_PROBE:dir});
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export function summary(rows) {
  const totals=['stock','core'].map(mode=>{
    const group=rows.filter(r=>r.mode===mode);
    const sum=f=>group.reduce((n,r)=>n+Number(f(r)),0);
    return {mode,runs:group.length,tokens:sum(r=>r.tokens),solved:sum(r=>r.solved),
      passed:sum(r=>r.passed),cases:sum(r=>r.cases),invalid:sum(r=>!r.valid),
      accuracy:sum(r=>r.passed/r.cases)/group.length,
      wrong:sum(r=>r.wrong.length),missing:sum(r=>r.missing.length),facts:group.length*4,
      contextDelivered:sum(r=>r.contextDelivered),mcpUsed:sum(r=>r.mcpCalls.length>0),
      adopted:sum(r=>r.contextDelivered||r.mcpCalls.length>0)};
  });
  const [base,core]=totals;
  const controls=rows.filter(r=>r.mode==='stock');
  const pairs=controls.map(r=>[r,rows.find(x=>x.mode==='core'&&x.round===r.round&&x.task===r.task)]);
  if (base.runs!==core.runs || !base.runs || pairs.some(([,x])=>!x)) throw Error('Incomplete pairs');
  const regressions=pairs.filter(([a,b])=>b.passed<a.passed || b.wrong.length+b.missing.length>a.wrong.length+a.missing.length);
  const byTask=tasks.map(([task])=>{
    const group=pairs.filter(([a])=>a.task===task);
    const sum=(i,key)=>group.reduce((n,p)=>n+p[i][key],0);
    return {task,stockTokens:sum(0,'tokens'),coreTokens:sum(1,'tokens'),
      stockPassed:sum(0,'passed'),corePassed:sum(1,'passed')};
  }).filter(r=>r.stockTokens || r.coreTokens);
  return {totals,byTask,cheaperPairs:pairs.filter(([a,b])=>b.tokens<a.tokens).length,
    tokenReductionPct:base.tokens?100*(1-core.tokens/base.tokens):null,
    adoptionPct:100*core.adopted/core.runs,accuracyPointChange:100*(core.accuracy-base.accuracy),
    wrongFactReductionPct:base.wrong && !base.missing && !core.missing?100*(1-core.wrong/base.wrong):null,
    regressions:regressions.map(([a])=>[a.task,a.round])};
}

export async function benchmark() {
  if (!setting(homedir()) || process.env.AGY_CORE_NO_PREFETCH==='1') throw Error('Enable trusted prefetch first.');
  const lock=join(homedir(),'.agy-core-benchmark-lock');
  try { mkdirSync(lock,{mode:0o700}); }
  catch { throw Error('Benchmark lock exists. Check for a running benchmark before removing ~/.agy-core-benchmark-lock.'); }
  let stopped=false;
  const stop=()=>{stopped=true;};
  const signals=['SIGINT','SIGTERM','SIGHUP'];
  for (const s of signals) process.on(s,stop);
  try {
    check(true);
    const fixtures=snapshots.map(s=>materialize(s));
    console.error('30 signed-in AGY requests. Keep other sessions closed while the managed plugin and MCP are toggled.');
    const rows=[], reverse=randomInt(2);
    for (let round=1;round<=3;round++) for (const [i,t] of tasks.entries()) {
      const order=(round+i+reverse)%2?['core','stock']:['stock','core'];
      for (const mode of order) {
        await tick();
        if (stopped) throw Error('Benchmark interrupted.');
        const row=arm(mode,()=>evaluate(mode,t,fixtures[i]));
        rows.push({...row,round,task:t[0]});
        console.log(JSON.stringify(rows.at(-1)));
      }
    }
    console.log(JSON.stringify(summary(rows)));
  } finally {
    for (const s of signals) process.off(s,stop);
    rmdirSync(lock);
  }
}

if (process.argv[1]===fileURLToPath(import.meta.url) && process.argv[2]==='--live') {
  benchmark().catch(e=>{console.error(e.message);process.exitCode=1;});
}
