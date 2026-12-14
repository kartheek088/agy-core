// One synthetic task, unchanged MCP registration, no transcript persistence here.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { question, score } from './cc-pairs.mjs';
import { suite } from './multi-live.mjs';
import { run } from './cc-live.mjs';

export function inspectReceipt(directory, response) {
  let record;
  try { record=JSON.parse(readFileSync(join(directory,'receipt.json'),'utf8')); }
  catch { return {hook:'unobserved', delivery:'unknown'}; }
  const hook=record.suggested?'suggestion-created':'skipped';
  const returned=typeof response==='string' && /[a-f0-9]{24}/i.test(response) &&
    response.toLowerCase().match(/[a-f0-9]{24}/g).some(value=>createHash('sha256').update(value).digest('hex')===record.digest);
  return {hook, first:record.first===true, matchedEvent:record.matchedEvent===true,
    classified:['trace','investigate'].includes(record.classified)?record.classified:null,
    delivery:returned?'confirmed':'unknown'};
}

export function probe(execute=run) {
  const directory=mkdtempSync('/tmp/agy-route-');
  try {
    const task=suite[0];
    const prompt=question(task).replace('"facts":[...]','"facts":[...],"receipt":null')+
      '\nIf a diagnostic receipt code was supplied in context, return it in receipt. Otherwise leave it null. Do not search for it.';
    return execute('natural',prompt,response=>({
      ...score(task,response), routing:inspectReceipt(directory,response)
    }), task[6], {...process.env,AGY_CORE_ROUTE_PROBE:directory});
  } finally { rmSync(directory,{recursive:true,force:true}); }
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if(process.argv[2]!=='--live') console.log('Use --live for one signed-in AGY request on the shipping fixture.');
  else try {
    const plugins=JSON.parse(execFileSync('agy',['plugin','list','--json'],{encoding:'utf8',timeout:15000}));
    const plugin=plugins.find(p=>p.name==='agy-core' && p.enabled && p.hooks?.includes('agy-core-routing'));
    if(!plugin || !readFileSync(join(plugin.path,'scripts/pre-invocation.mjs'),'utf8').includes('AGY_CORE_ROUTE_PROBE'))
      throw Error('Update AGY-Core before running this diagnostic.');
    const list=execFileSync('agy',['mcp','list'],{encoding:'utf8',timeout:15000});
    if(!/^agy-core\s+stdio\s+enabled\s+.*--auto\s*$/m.test(list)) throw Error('Automatic MCP must be enabled.');
    console.log(JSON.stringify(probe()));
  } catch (error) {
    console.error(error.message.startsWith('AGY did not finish') || error.message.startsWith('Update AGY-Core') ||
      error.message.startsWith('Automatic MCP') ? error.message : 'Probe failed. Check plugin installation, AGY sign-in and CLI output format.');
    process.exitCode=1;
  }
}
