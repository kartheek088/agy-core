// Opt-in, one AGY profile. No model output is executed.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from './cc-live.mjs';

const states = 'pending_approval rejected changes_requested delivered accepted declined submitted completed withdrawn expired'.split(' ');
export const tasks = [
  ['moderation', 'whether moderate_dare permits moving status to target status action, assuming staff',
    'delivered rejected changes_requested completed',
    ['pending_approval delivered','pending_approval rejected','submitted completed','submitted changes_requested'],
    'Does delivery notify the receiver? Does rejection notify the receiver? Is moderate_dare guarded by is_admin directly? Does it write dare_history?',
    [true,false,false,true]],
  ['response', 'whether respond_dare allows the input action on status, assuming approved receiver',
    'accept decline submit',
    ['delivered accept','delivered decline','accepted submit','changes_requested submit'],
    'Does respond_dare truncate the response column to 1000 characters? Does it truncate the history note using left()? Does it notify the giver? Does it require uploaded proof before updating?',
    [true,false,true,false]],
  ['limits', 'whether a dare with status counts toward the send_dare limit named by action (total, daily or pending), assuming created one hour ago',
    'total daily pending',
    [...states.filter(x=>!['rejected','withdrawn'].includes(x)).map(x=>x+' total'), ...states.map(x=>x+' daily'),
      ...['pending_approval','delivered','accepted','submitted'].map(x=>x+' pending')],
    'Does send_dare use a rolling one-day window? Does it require an assignment? Does it insert a notification directly? Does the pending count filter by deadline?',
    [true,true,false,false]]
];

export function question(task) {
  return `Inspect only the checked-in ${task[6] ? 'source files. Trace the active entry point across modules, ignoring stale documentation' : 'SQL migrations'}. Do not edit files, use the network or run project code.
Return only JSON {"code":"...","facts":[...]}.
Write a JavaScript boolean expression for ${task[1]}. status is a valid ${task[6] ? 'state from the active module' : 'dare status'}. action is a string, examples: ${task[2]}. Reject unknown actions.
Use ONLY comparisons of status or action to quoted lowercase strings with === or !==, parentheses, && and ||. No return, functions, methods or other syntax.
facts must be four JSON booleans in order (null for unknown). ${task[4]}`;
}

// Parse a small JS expression grammar with JS operator precedence.
function compile(code) {
  if (typeof code !== 'string' || code.length > 2048) throw Error();
  const tokens = code.match(/'\w+'|"\w+"|\w+|===|!==|&&|\|\||\S/g) ?? [];
  let i=0;
  function atom() {
    const name=tokens[i++];
    if (name==='(') {
      const f=or();
      if (tokens[i++]!==')') throw Error();
      return f;
    }
    const op=tokens[i++], value=tokens[i++];
    if (!['status','action'].includes(name) || !['===','!=='].includes(op) ||
        !/^(['"])[a-z_]+\1$/.test(value)) throw Error();
    return x => (x[name]===value.slice(1,-1)) === (op==='===');
  }
  function combine(next, op) {
    const fs=[next()];
    while (tokens[i]===op) { i++; fs.push(next()); }
    return x=>op==='&&' ? fs.every(f=>f(x)) : fs.some(f=>f(x));
  }
  const or=()=>combine(()=>combine(atom,'&&'),'||');
  const f=or();
  if (i!==tokens.length) throw Error();
  return f;
}

export function score(task, response) {
  let answer;
  try { answer=JSON.parse(response.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/g,'')); } catch {}
  const facts=Array.isArray(answer?.facts) ? answer.facts : [];
  const missing=[], wrong=[];
  task[5].forEach((v,i)=>{
    if (typeof facts[i]!=='boolean') missing.push(i+1);
    else if (facts[i]!==v) wrong.push(i+1);
  });
  const actions=[...task[2].split(' '),'unknown'];
  let passed=0, valid=false;
  try {
    const f=compile(answer?.code);
    valid=true;
    for (const status of task[7] ?? states) for (const action of actions) {
      if (f({status, action})===task[3].includes(status+' '+action)) passed++;
    }
  } catch {}
  const cases=(task[7] ?? states).length*actions.length;
  return { valid, passed, cases, solved:valid && passed===cases, wrong, missing };
}

const agy=(...args)=>execFileSync('agy',['mcp',...args],{encoding:'utf8',timeout:15000});
function check(expected) {
  if (agy('list').match(/^agy-core\s+stdio\s+(enabled|disabled)\b/m)?.[1]!==expected)
    throw Error('Unexpected agy-core state. Check agy mcp list.');
}
export function compare(rounds, execute=run, suite=tasks) {
  check('enabled');
  const rows=[];
  const modes=['off','natural','directed'];
  for (let r=0;r<rounds;r++) for (const [i,task] of suite.entries()) {
    for (let j=0;j<3;j++) {
      const mode=modes[(i+j+r)%3];
      let row;
      try {
        if (mode==='off') agy('disable','agy-core');
        check(mode==='off'?'disabled':'enabled');
        row=execute(mode,question(task),s=>score(task,s),task[6]);
        if(mode==='off' && row.mcpCalls.length) throw Error('Contaminated control');
      } finally {
        if(mode==='off') { agy('enable','agy-core'); check('enabled'); }
      }
      rows.push(row);
      console.log(JSON.stringify({round:r+1,task:task[0],...row}));
    }
  }
  const totals=modes.map(mode=>{
    const group=rows.filter(x=>x.mode===mode);
    const controls=rows.filter(x=>x.mode==="off");
    const sum=f=>group.reduce((n,x,i)=>n+f(x,i),0);
    return {mode, runs:group.length, used:sum(x=>Number(x.mcpCalls.length>0)), tokens:sum(x=>x.tokens),
      solved:sum(x=>Number(x.solved)), invalid:sum(x=>Number(!x.valid)), wrong:sum(x=>x.wrong.length),
      missing:sum(x=>x.missing.length), facts:group.length*4,
      cheaperThanOff:sum((x,i)=>Number(x.tokens<controls[i].tokens))};
  });
  console.log(JSON.stringify({totals}));
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (!['--pilot','--repeat'].includes(process.argv[2])) console.log('Use --pilot (9 requests) or --repeat (27). Temporarily toggles agy-core profile-wide. Close other AGY sessions first.');
  else compare(process.argv[2]==='--pilot'?1:3);
}
