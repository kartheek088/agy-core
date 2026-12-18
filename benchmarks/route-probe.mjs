// Paired diagnostics, unchanged MCP registration, no transcript persistence here.
import { setting } from '../scripts/prefetch-setting.mjs';
import { homedir } from 'node:os';
import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { question, score } from './cc-pairs.mjs';
import { realTasks } from './real-tasks.mjs';
import { suite } from './multi-live.mjs';
import { run } from './cc-live.mjs';

export function inspectReceipt(directory, response) {
  let record;
  try { record=JSON.parse(readFileSync(join(directory,'receipt.json'),'utf8')); }
  catch { return {hook:'unobserved', delivery:'unknown'}; }
  const hook=record.suggested?'suggestion-created':'skipped';
  const returned=typeof response==='string' && /[a-f0-9]{24}/i.test(response) &&
    response.toLowerCase().match(/[a-f0-9]{24}/g).some(value=>createHash('sha256').update(value).digest('hex')===record.digest);
  return {hook, sourceBytes:Number.isSafeInteger(record.sourceBytes)?record.sourceBytes:null, first:record.first===true, matchedEvent:record.matchedEvent===true,
    classified:['trace','investigate'].includes(record.classified)?record.classified:null,
    delivery:returned?'confirmed':'unknown'};
}

export function probe(execute=run,mode='natural',task=suite[0]) {
  const directory=mkdtempSync('/tmp/agy-route-');
  try {
    const prompt=question(task).replace('"facts":[...]','"facts":[...],"receipt":null')+
      '\nIf a diagnostic receipt code was supplied in context, return it in receipt. Otherwise leave it null. Do not search for it.';
    return execute(mode,prompt,response=>({
      ...score(task,response), routing:inspectReceipt(directory,response)
    }), task[6], {...process.env,...(mode==="baseline"?{AGY_CORE_NO_PREFETCH:"1"}:{}),AGY_CORE_ROUTE_PROBE:directory});
  } finally { rmSync(directory,{recursive:true,force:true}); }
}

export function automaticPair(execute=run,task=suite[0],reverse=Boolean(randomInt(2))) {
  const order=reverse?['baseline','automatic']:['automatic','baseline'];
  const rows=order.map(mode=>probe(execute,mode,task));
  const base=rows.find(row=>row.mode==='baseline');
  const auto=rows.find(row=>row.mode==='automatic');
  const verified=base.routing.sourceBytes===0 && auto.routing.sourceBytes>0 &&
    rows.every(row=>row.routing.delivery==='confirmed');
  return {rows,verified,tokenDelta:verified?auto.tokens-base.tokens:null,
    bothCorrect:rows.every(row=>row.solved && !row.wrong.length && !row.missing.length)};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if(!['--live','--pair','--real'].includes(process.argv[2])) console.log('Use --live for one signed-in AGY request on the shipping fixture.');
  else try {
    const plugins=JSON.parse(execFileSync('agy',['plugin','list','--json'],{encoding:'utf8',timeout:15000}));
    const plugin=plugins.find(p=>p.name==='agy-core' && p.enabled && p.hooks?.includes('agy-core-routing'));
    if(!plugin || !readFileSync(join(plugin.path,'scripts/pre-invocation.mjs'),'utf8').includes('AGY_CORE_ROUTE_PROBE'))
      throw Error('Update AGY-Core before running this diagnostic.');
    const list=execFileSync('agy',['mcp','list'],{encoding:'utf8',timeout:15000});
    if(!/^agy-core\s+stdio\s+enabled\s+.*--auto\s*$/m.test(list)) throw Error('Automatic MCP must be enabled.');
    if (process.argv[2]!=='--live') {
      if (!setting(homedir()) || process.env.AGY_CORE_NO_PREFETCH==='1' || plugin.version!=='0.10.0')
        throw Error('Update AGY-Core and enable prefetch first.');
      if (process.argv[2]==='--real') {
        const reverse=Boolean(randomInt(2));
        for (const [i,task] of realTasks.entries()) {
          const pair=automaticPair(run,task,i===0?reverse:!reverse);
          console.log(JSON.stringify({task:task[0],...pair}));
        }
      } else console.log(JSON.stringify(automaticPair()));
    } else console.log(JSON.stringify(probe()));
  } catch (error) {
    console.error(error.message.startsWith('AGY did not finish') || error.message.startsWith('Update AGY-Core') ||
      error.message.startsWith('Automatic MCP') ? error.message : 'Probe failed. Check plugin installation, AGY sign-in and CLI output format.');
    process.exitCode=1;
  }
}
