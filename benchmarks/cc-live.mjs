// Opt-in paired diagnostic. Only the pinned public source snapshot or a built-in fixture is materialized.
// Never run model-generated code. Report metrics, not transcripts or credentials.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const commit = 'c436759ecab42225c8151174403f5cbe2a123092';
const model = 'gemini-4-hydrogen-medium';
const expected = {
  resetPath: '/login', minParticipants: 2, assignmentRpc: 'generate_assignments',
  moderatorRpc: 'moderate_dare', proofRpc: 'respond_dare', changesRecipient: 'giver',
  adminChangesTab: false, expiryImplemented: false,
};
const prompt = `Inspect the checked-in code only. Do not edit files, use the network or run project code.
Return a single JSON object without markdown. Use null when unsure.
resetPath: password reset redirect pathname.
minParticipants: minimum approved participants to generate assignments (number).
assignmentRpc, moderatorRpc, proofRpc: exact SQL function names for assigning buddies, moderating a dare, and submitting proof.
changesRecipient: who gets notified when changes are requested (giver, receiver, both, neither).
adminChangesTab: does the admin Dare Centre have a changes_requested tab (boolean)?
expiryImplemented: is automatic deadline expiry implemented in this checkout (boolean)?
transitions: generate a JSON lookup table for the admin moderation logic. Map each allowed initial status to an array of all allowed target statuses from the database function. Omit initial states with no transitions.`;

export function grade(response) {
  let answer;
  try { answer = JSON.parse(response.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, '')); }
  catch { return { invalidJSON: true }; }
  const wrong = [], missing = [];
  for (const [key, value] of Object.entries(expected)) {
    if (answer?.[key] == null) missing.push(key);
    else if (answer[key] !== value) wrong.push(key);
  }
  const transitions = answer?.transitions;
  const tableCorrect = Boolean(transitions && Object.keys(transitions).length === 2 &&
    ['pending_approval', 'submitted'].every((key, i) => Array.isArray(transitions[key]) &&
      JSON.stringify(transitions[key].toSorted()) === JSON.stringify(i ? ['changes_requested','completed'] : ['delivered','rejected'])));
  return { correct: 8 - wrong.length - missing.length, wrong, missing, tableCorrect };
}

export function summarize(raw, score = grade) {
  const calls = new Map();
  let result, init;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.init) init = event.init;
    if (event.result) result = event.result;
    const step = event.step_update;
    if (step?.step_type === 'tool' && step.state === 'DONE') calls.set(step.step_index, step);
  }
  if (init?.model !== model || result?.status !== 'SUCCESS' || !Number.isInteger(result.usage?.total_tokens)) {
    throw new Error('Missing model, final success or token data. No score recorded.');
  }
  const tools = [...calls.values()];
  const seen = new Set();
  const metrics = {schemaReads:0, outputReads:0, projectReads:0, repeatedReadRequests:0,
    schemaBytes:0, unknownSchemaSizes:0, observedMcpBytes:0, mcpWithoutOutput:0, mcpSeconds:0};
  const mcpCalls=[];
  let reads=0;
  for (const step of tools) {
    const {parameters:p={},output}=step.tool_info ?? {};
    const bytes=output==null ? 0 : Buffer.byteLength(typeof output==='string'?output:JSON.stringify(output));
    if (step.tool_name==='read_file') {
      reads++;
      if (typeof p.Path!=='string') continue;
      const key=JSON.stringify(Object.entries(p).sort(([a],[b])=>a.localeCompare(b)));
      if (seen.has(key)) metrics.repeatedReadRequests++;
      seen.add(key);
      if (p.Path.includes('/antigravity-cli/mcp/agy-core/')) {
        metrics.schemaReads++;
        const report=typeof output==='string' && output.match(/^\d+ lines?, (\d+) bytes?$/);
        if (report) metrics.schemaBytes+=Number(report[1]);
        else metrics.unknownSchemaSizes++;
      } else if (p.Path.includes('/.system_generated/steps/')) metrics.outputReads++;
      else if (init.cwd) {
        const rel=relative(init.cwd,resolve(init.cwd,p.Path));
        if (rel!=='..' && !rel.startsWith('../') && !isAbsolute(rel)) metrics.projectReads++;
      }
    }
    if (step.tool_name==='call_mcp_tool' && p.ServerName==='agy-core') {
      mcpCalls.push(/^agy_[a-z_]+$/.test(p.ToolName) ? p.ToolName : 'unknown');
      metrics.observedMcpBytes+=bytes;
      if (output==null) metrics.mcpWithoutOutput++;
      metrics.mcpSeconds+=step.duration_seconds ?? 0;
    }
  }
  // Thinking and cache counters may overlap other categories. Never add them.
  const usage = Object.fromEntries(['input_tokens','output_tokens','thinking_tokens','cache_read_tokens','total_tokens']
    .map(key=>[key,Number.isSafeInteger(result.usage[key]) ? result.usage[key] : null]));
  return {model, usage, seconds:result.duration_seconds, tokens:result.usage.total_tokens,
    reads,mcpCalls,metrics,...score(result.response)};
}

export function run(mode, question = prompt, score = grade, fixture, env = {...process.env, AGY_CORE_NO_PREFETCH:'1'}) {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-live-'));
  try {
    if (fixture && typeof fixture === 'object') {
      for (const [name, body] of Object.entries(fixture)) {
        if (!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(js|jsx|py|sql|md)$/.test(name)) throw Error('Bad fixture path');
        mkdirSync(dirname(join(cwd,name)),{recursive:true});
        writeFileSync(join(cwd,name),body,{flag:'wx'});
      }
    } else {
      const core = fixture === 'core-snapshot';
      const repo = core ? fileURLToPath(new URL('../', import.meta.url)) : process.cwd();
      const revision = core ? '006803fa0e1f07adca385163e186d6b2290962e8' : commit;
      const paths = core ? ['scripts','mcp','rules','skills','agents','plugin.json','hooks.json','package.json']
        : ['src','supabase','package.json','README.md'];
      const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {cwd:repo});
      const files = git('ls-tree', '-r', '--name-only', revision, '--', ...paths);
      for (const path of files.toString().trim().split('\n')) {
        if (core && path.startsWith('scripts/parsers/')) continue;
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), git('show', revision + ':' + path));
      }
    }
    execFileSync('git', ['init', '-q', '--template='], { cwd });
    execFileSync('git', ['add', '.'], { cwd });
    const instruction = mode === 'directed' ? ' Prefer one agy-core agy_investigate call for evidence and read only missing ranges.' : '';
    const child = spawnSync('agy', ['--sandbox', '--mode', 'plan', '--model', model, ...(['stock','core'].includes(mode)?['--effort','medium']:[]),
      '--print-timeout', '150s', '--output-format', 'stream-json', '-p', question + instruction],
      { cwd, env, encoding: 'utf8', timeout: 170000, maxBuffer: 16 * 1024 * 1024 });
    if (child.status !== 0) throw new Error('AGY did not finish. Check sign-in, model availability, sandbox support and quota.');
    if (execFileSync('git', ['status', '--porcelain'], { cwd }).toString().split('\n').some(line => line && !line.startsWith('A  '))) {
      throw new Error('Unexpected workspace changes. Discarding run.');
    }
    return { mode, ...summarize(child.stdout, score) };
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--live') console.log('From the CC checkout pass --live to use two authenticated AGY requests.');
  else for (const mode of ['natural', 'directed']) console.log(JSON.stringify(run(mode)));
}
