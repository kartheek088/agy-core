import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, constants, createReadStream, createWriteStream, existsSync, linkSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createFixture } from '../benchmarks/repository.mjs';

const entry = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
const timeout = { timeout: 7000 };
const source = 'export function countItems() { return 3; }';
const files = {
  'lib/items.mjs': source + '\n',
  'app.mjs': "import { countItems } from './lib/items.mjs';\nexport const count = countItems();\n",
  'tests/app.test.mjs': "import { count } from '../app.mjs';\nif (count !== 3) throw Error('Unexpected count');\n",
  'notes.md': 'Approved project note\n',
  'replace.md': 'Replaceable evidence\n',
};
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'agy-mcp-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project');
  const state = join(temp, 'state');
  mkdirSync(state, 0o700);
  createFixture(root, files, true);
  return { root, state, temp };
}

// Real OS pipes connect the official SDK client to a separate stdio server.
// Named pipes work both in CI and in sandboxes that restrict Node's socketpair-based spawn pipes.
function wire(t, fixture, options = {}) {
  const directory = mkdtempSync(join(fixture.temp, 'stdio-'));
  const inputPath = join(directory, 'in');
  const outputPath = join(directory, 'out');
  execFileSync('/usr/bin/mkfifo', ['-m', '600', inputPath, outputPath], { stdio: 'ignore' });
  const keepers = [openSync(inputPath, constants.O_RDWR), openSync(outputPath, constants.O_RDWR)];
  const childIn = openSync(inputPath, 'r');
  const childOut = openSync(outputPath, 'w');
  const errorPath = join(directory, 'stderr');
  const childErr = openSync(errorPath, 'wx', 0o600);
  const input = createWriteStream(inputPath, { fd: openSync(inputPath, 'w') });
  const output = createReadStream(outputPath, { fd: openSync(outputPath, 'r') });
  const command = options.command ?? process.execPath;
  const args = options.args ?? [entry, '--root', fixture.root, '--state-dir', fixture.state,
    ...(options.write ? ['--allow-state-writes'] : [])];
  const child = spawn(command, args, { stdio: [childIn, childOut, childErr],
    env: { PATH: '/usr/bin:/bin', TMPDIR: fixture.temp, XDG_STATE_HOME: fixture.state },
    cwd: options.cwd ?? fixture.temp });
  // Source analysis requires scratch outside the project; both paths are disposable fixtures.
  const exit = once(child, 'exit');
  for (const fd of [...keepers, childIn, childOut, childErr]) closeSync(fd);
  t.after(async () => {
    input.end();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exit;
    output.destroy();
  });
  return { input, output, exit, errorPath };
}

async function connect(t, fixture, options) {
  const io = wire(t, fixture, options);
  const client = new Client({ name: 'agy-core-tests', version: '1.0.0' }, {
    versionNegotiation: { mode: options?.mode ?? 'legacy' },
  });
  const channel = new StdioServerTransport(io.output, io.input);
  await client.connect(channel, timeout);
  t.after(() => client.close());
  const call = (name, args = {}) => client.callTool({ name: 'agy_' + name, arguments: args }, timeout);
  const get = async (...args) => {
    const response = await call(...args);
    assert.ok(!response.isError, JSON.stringify(response));
    assert.equal(response.structuredContent.ok, true);
    assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
    return response.structuredContent.data;
  };
  return { client, call, get };
}

test('MCP legacy initialization and strict read-only tool discovery', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f);
  assert.equal(client.client.getServerVersion().name, 'agy-core');
  const { tools } = await client.client.listTools({}, timeout);
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'artifacts', 'audit', 'batch', 'completion', 'context', 'health', 'impact', 'investigate', 'map', 'memory',
    'permissions', 'quality', 'recovery', 'review', 'route', 'task', 'trace',
  ].map(name => 'agy_' + name));
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint && tool.inputSchema.type === 'object'));
  assert.equal((await client.get('health')).repository.status, 'available');
  await assert.rejects(client.call('task_write', { confirm: true }), /not found/);
  assert.equal(existsSync(join(f.state, 'agy-core')), false);
});

test('MCP modern protocol discovery and tool call', timeout, async t => {
  const client = await connect(t, fixture(t), { mode: { pin: '2026-07-28' } });
  assert.ok(client.client.getDiscoverResult());
  assert.ok((await client.client.listTools({}, timeout)).tools.some(tool => tool.name === 'agy_health'));
  const health = await client.get('health');
  assert.equal(health.protocols[0], '2026-07-28');
  assert.equal(health.stateWrites, false);
});

test('context, dependency, impact and deduplicated batch use the real engines', timeout, async t => {
  const client = await connect(t, fixture(t));
  assert.ok((await client.get('context', { query: 'countItems' })).results.some(row => row.path === 'lib/items.mjs'));
  assert.equal((await client.get('map', { focus: ['lib/items.mjs'] })).results[0].path, 'lib/items.mjs');
  assert.ok((await client.get('trace', { symbol: 'countItems', scope: ['lib', 'app.mjs'] })).results.some(row => row.path === 'app.mjs'));
  assert.ok((await client.get('impact', { file: 'lib/items.mjs' })).results.some(row => row.test));
  const read = { op: 'read', file: 'lib/items.mjs', start: 1, end: 1 };
  const batch = await client.get('batch', { operations: [read, read, { op: 'overview' }, { op: 'changes' }, { op: 'visual' }, { op: 'map' }] });
  assert.deepEqual(batch.operations.map(row => row.status), ['complete', 'complete', 'complete', 'complete', 'complete', 'complete']);
  assert.equal(batch.excerpts.length, 1);
  assert.equal(batch.excerpts[0].text, source);
  assert.deepEqual(batch.operations[0].data.excerptIds, batch.operations[1].data.excerptIds);
});

test('routing, recovery and permission previews have advisory semantics', timeout, async t => {
  const client = await connect(t, fixture(t));
  const route = await client.get('route', { intent: 'review', risks: ['outside-root'], independent: 4 });
  assert.equal(route.permissions.profile, 'sensitive');
  assert.equal(route.permissions.appliesSettings, false);
  assert.equal(route.delegation.agents, 0);
  assert.equal((await client.get('recovery', { cause: 'transient', retries: 0, changed: true, idempotent: true })).retry, true);
  assert.ok((await client.get('permissions')).profiles.untrusted);
});

test('strict schemas reject unknown fields, invalid targets, ranges and oversized calls', timeout, async t => {
  const client = await connect(t, fixture(t), { write: true });
  for (const [name, input] of [
    ['health', { root: '/other/workspace' }],
    ['context', { query: 'countItems', depth: 6 }],
    ['batch', { operations: [{ op: 'read', file: 'notes.md', start: 2, end: 1 }] }],
    ['impact', { file: 'app.mjs', symbol: 'countItems' }],
    ['memory_write', { change: { action: 'clear' } }],
    ['quality_write', { confirm: true, taskId: 'quality', change: { action: 'verify', check: 'project-tests' } }],
    ['batch', { operations: Array.from({ length: 9 }, () => ({ op: 'overview' })) }],
  ]) assert.equal((await client.call(name, input)).isError, true, name);
  const claim = { title: 'Bounded test fixture', category: 'testing', classification: 'informational',
    confidence: 'high', severity: 'none', remediation: 'x'.repeat(400),
    references: [{ path: 'app.mjs', start: 1, end: 1, evidence: 'x'.repeat(950) }] };
  const response = await client.call('audit', { findings: Array(16).fill(claim) });
  assert.equal(response.structuredContent.error.code, 'INPUT_LIMIT');
  const batch = await client.get('batch', { operations: [{ op: 'overview' }, { op: 'trace', symbol: 'countItems' }], bytes: 3000 });
  assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 3000);
});

test('MCP blocks traversal, sensitive paths, symlink and hard-link escapes', timeout, async t => {
  const f = fixture(t);
  const outside = join(f.temp, 'outside.md');
  writeFileSync(outside, 'This unrelated content must stay private.\n');
  symlinkSync(outside, join(f.root, 'link.md'));
  symlinkSync(f.temp, join(f.root, 'linked-dir'));
  linkSync(outside, join(f.root, 'hard.md'));
  unlinkSync(join(f.root, 'replace.md'));
  symlinkSync(outside, join(f.root, 'replace.md'));
  const client = await connect(t, f);
  for (const path of ['../outside.md', outside, '.env', '.git/config', '.mcp.json', '.mozilla/profile.json']) {
    assert.equal((await client.call('artifacts', { paths: [path] })).isError, true);
  }
  const { artifacts } = await client.get('artifacts', { paths: ['link.md', 'linked-dir/outside.md', 'hard.md', 'notes.md', 'replace.md'] });
  assert.deepEqual(artifacts.map(row => row.status), ['unavailable', 'unavailable', 'unavailable', 'observed', 'unavailable']);
  assert.match(artifacts[3].sha256, /^[a-f0-9]{64}$/);
  const batch = await client.get('batch', { operations: [{ op: 'read', file: 'replace.md' }] });
  assert.equal(batch.operations[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify({ artifacts, batch }), /unrelated content/);
});

test('memory and checkpoints remain isolated across roots and survive read-only restart', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f, { write: true });
  const record = (await client.get('memory_write', { confirm: true, change: { action: 'add',
    record: { text: 'Review countItems.', kind: 'requirement', trust: 'user-confirmed', provenance: 'Test fixture' } } })).record;
  const taskId = 'handoff';
  await client.get('task_write', { taskId, confirm: true, change: { action: 'start', title: 'Handoff',
    requirements: [{ text: 'Review the deliverable.', origin: 'user' }],
    steps: [{ id: 'check', text: 'Inspect the note.', needs: [], status: 'pending' }],
  } });
  await client.get('task_write', { taskId, confirm: true, change: { action: 'update', revision: 1, artifacts: ['notes.md'] } });
  assert.equal((await client.call('task_write', { taskId, confirm: true,
    change: { action: 'update', revision: 1 } })).isError, true);
  const readOnly = await connect(t, f);
  assert.equal((await readOnly.get('memory', { id: record.id })).records[0].id, record.id);
  assert.equal((await readOnly.get('task', { action: 'resume', taskId })).artifacts[0].status, 'current');
  writeFileSync(join(f.root, 'notes.md'), 'Revised note\n');
  assert.equal((await readOnly.get('task', { action: 'resume', taskId })).artifacts[0].status, 'stale');
  const other = join(f.temp, 'other');
  createFixture(other, files, true);
  const isolated = await connect(t, { ...f, root: other });
  assert.deepEqual((await isolated.get('memory')).records, []);
  assert.deepEqual((await isolated.get('task', { action: 'list' })).tasks, []);
  renameSync(f.root, join(f.temp, 'previous'));
  createFixture(f.root, files, true);
  assert.equal((await readOnly.call('task', { action: 'list' })).isError, true);
  assert.equal((await readOnly.call('memory')).isError, true);
});

test('MCP validates audit evidence, runs a fixed syntax check and reports stale completion', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f, { write: true });
  const taskId = 'quality';
  const claim = { title: 'Count function observed', category: 'correctness', classification: 'informational',
    confidence: 'high', severity: 'none', remediation: 'No change requested.',
    references: [{ path: 'lib/items.mjs', start: 1, end: 1, evidence: source }] };
  assert.equal((await client.get('audit', { findings: [claim] })).findings[0].classification, 'informational');
  assert.equal((await client.call('audit', { findings: [{ ...claim,
    references: [{ ...claim.references[0], evidence: 'unmatched' }] }] })).isError, true);
  await client.get('quality_write', { taskId, confirm: true, change: { action: 'init',
    spec: { title: 'Count review', items: [{ id: 'requirement', kind: 'requirement', origin: 'user', text: 'Keep the count stable.' }],
      checks: ['javascript-syntax', 'project-tests'] } } });
  assert.equal((await client.get('quality', { action: 'list' })).tasks[0].id, taskId);
  assert.equal((await client.get('quality', { action: 'show', taskId })).id, taskId);
  assert.equal((await client.get('quality', { action: 'checks' })).builtIn.includes('javascript-syntax'), true);
  const manual = await client.get('quality_write', { taskId, confirm: true,
    change: { action: 'verify', check: 'project-tests', status: 'blocked', reason: 'Test runner unavailable in preview.' } });
  assert.equal(manual.status, 'blocked');
  const check = await client.get('quality_write', { taskId, confirm: true, change: { action: 'verify', check: 'javascript-syntax' } });
  assert.equal(check.status, 'passed');
  assert.equal((await client.get('completion', { taskId })).status, 'incomplete');
  writeFileSync(join(f.root, 'lib/items.mjs'), source.replace('3', '4') + '\n');
  assert.equal((await client.get('completion', { taskId })).requiredChecks[0].status, 'stale');
  assert.ok((await client.get('review', { taskId })).verification.some(row => row.status === 'stale'));
  assert.equal((await client.get('quality_write', { taskId, confirm: true, change: { action: 'delete' } })).deleted, taskId);
  assert.deepEqual((await client.get('quality', { action: 'list' })).tasks, []);
});

test('MCP legacy negotiation, malformed JSON recovery, unknown method and EOF shutdown', timeout, async t => {
  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2099-01-01']) {
    const io = wire(t, fixture(t));
    const lines = createInterface({ input: io.output })[Symbol.asyncIterator]();
    const send = (id, method, params) => io.input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    io.input.write('{malformed}\n');
    send(1, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'raw', version: '1' } });
    const initialized = JSON.parse((await lines.next()).value);
    assert.equal(initialized.result.protocolVersion, version === '2099-01-01' ? '2025-11-25' : version);
    send(undefined, 'notifications/initialized');
    send(2, 'test/unknown');
    assert.equal(JSON.parse((await lines.next()).value).error.code, -32601);
    io.input.end();
    assert.deepEqual(await io.exit, [0, null]);
  }
});

test('oversized wire traffic closes cleanly and a symlink root fails at startup', timeout, async t => {
  const f = fixture(t);
  const io = wire(t, f);
  io.input.on('error', error => assert.equal(error.code, 'EPIPE'));
  io.input.end('x'.repeat(70000));
  assert.deepEqual(await io.exit, [0, null]);
  assert.match(readFileSync(io.errorPath, 'utf8'), /oversized/);
  const alias = join(f.temp, 'alias');
  symlinkSync(f.root, alias);
  const blocked = wire(t, { ...f, root: alias });
  assert.deepEqual(await blocked.exit, [1, null]);
  assert.match(readFileSync(blocked.errorPath, 'utf8'), /canonical/);
  const unauthorized = wire(t, f, { args: [entry, '--root', f.root, '--allow-state-writes'] });
  assert.deepEqual(await unauthorized.exit, [1, null]);
  assert.match(readFileSync(unauthorized.errorPath, 'utf8'), /--state-dir/);
});

test('documented Antigravity, Claude Code and Codex launch examples connect via the SDK', { timeout: 12000 }, async t => {
  const f = fixture(t);
  const examples = new URL('../mcp/examples/', import.meta.url);
  const json = file => JSON.parse(readFileSync(new URL(file, examples))).mcpServers['agy-core'];
  const toml = spawnSync('/usr/bin/python3', ['-c',
    'import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))["mcp_servers"]["agy-core"]))',
    fileURLToPath(new URL('codex.toml', examples))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(toml.status, 0, toml.stderr);
  for (const config of [json('antigravity.json'), json('claude-code.json'), JSON.parse(toml.stdout)]) {
    assert.equal(config.command, '/absolute/path/to/node');
    assert.deepEqual(config.args, ['/absolute/path/to/agy-core/mcp/server.mjs', '--root', '/absolute/path/to/project']);
    const client = await connect(t, f, { command: process.execPath, args: [entry, config.args[1], f.root] });
    assert.equal((await client.get('health')).repository.status, 'available');
  }
});

test('map and lookup share a batch index without a map query', timeout, async t => {
  const client = await connect(t, fixture(t));
  const batch = await client.get('batch', { operations: [
    { op: 'map', focus: ['lib/items.mjs'] }, { op: 'lookup', query: 'countItems' },
  ] });
  assert.deepEqual(batch.operations.map(row => row.status), ['complete', 'complete']);
  assert.equal(batch.operations[0].data.results[0].path, 'lib/items.mjs');
});

test('map budgets cover the structured response and reject an oversized first row', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f);
  const bytes = 2000;
  const response = await client.call('map', { bytes });
  assert.equal(response.structuredContent.ok, true);
  assert.ok(Buffer.byteLength(response.content[0].text) <= bytes);
  writeFileSync(join(f.root, 'lib/items.mjs'), Array.from({ length: 12 }, (_, i) =>
    'export function fn' + i + 'x'.repeat(130) + '() {}').join('\n'));
  const oversized = await client.call('map', { bytes, scope: ['lib'] });
  assert.equal(oversized.isError, true);
  assert.match(oversized.structuredContent.error.message, /output budget/);
});

test('auto MCP isolates concurrent sessions and finds parents', { timeout: 25000 }, async t => {
  const f = fixture(t);
  const other = join(f.temp, 'other');
  createFixture(other, { 'other.js': 'export const different = 2;' });
  const open = cwd => connect(t, f, { cwd, args: [entry, '--auto'] });
  const [a, b] = await Promise.all([open(join(f.root, 'lib')), open(other)]);
  const paths = async session => (await session.get('map')).results.map(item => item.path);
  assert.deepEqual(await paths(b), ['other.js']);
  assert.ok((await paths(a)).includes('app.mjs'));
  assert.ok(!(await paths(a)).includes('other.js'));
  assert.equal((await a.get('health')).stateWrites, false);
});

test('auto MCP idles outside Git and stops at unsupported inner worktrees', timeout, async t => {
  const f = fixture(t);
  const open = cwd => connect(t, f, { cwd, args: [entry, '--auto'] });
  const idle = await open(f.temp);
  assert.equal((await idle.get('health')).repository.status, 'inactive');
  assert.deepEqual((await idle.client.listTools({}, timeout)).tools.map(x => x.name), ['agy_health']);
  writeFileSync(join(f.root, 'lib/.git'), 'gitdir: elsewhere');
  const nested = await open(join(f.root, 'lib'));
  assert.equal((await nested.get('health')).repository.status, 'inactive');
});

test('session summaries invalidate edits and investigation IDs only reuse unchanged evidence', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f);
  const input = { task: 'countItems', bytes: 2000 };
  const first = await client.get('investigate', input);
  assert.equal(first.cacheHits, 0);
  assert.ok(first.results.some(row => row.text.includes('return 3')));
  const known = first.results.map(row => row.id);
  const second = await client.get('investigate', { ...input, known });
  assert.ok(second.cacheHits > 0);
  assert.deepEqual(second.results.map(row => row.id), known);
  assert.ok(second.results.every(row => row.reused && !row.text));
  writeFileSync(join(f.root, 'lib/items.mjs'), 'export function countItems() { return 7; }\n');
  const changed = await client.get('investigate', { ...input, known });
  assert.ok(changed.results.some(row => row.text?.includes('return 7')));
  assert.ok(!changed.results.some(row => row.text?.includes('return 3')));
  const batch = await client.get('batch', { operations: [{ op: 'map' }] });
  assert.ok(batch.preparation.cacheHits > 0);
  unlinkSync(join(f.root, 'lib/items.mjs'));
  const after = await client.get('investigate', input);
  assert.ok(!after.results.some(row => row.path === 'lib/items.mjs'));
  assert.equal(existsSync(join(f.state, 'agy-core')), false);
});

test('investigation enforces scope, byte budgets and deduplicates repeated terms', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f);
  const request = { task: 'countItems countItems', scope: ['lib'], bytes: 2000 };
  const data = await client.get('investigate', request);
  assert.deepEqual(data.results.map(row => row.path), ['lib/items.mjs']);
  assert.ok(Buffer.byteLength(JSON.stringify({ ok: true, data })) <= request.bytes);
  const repeated = await client.get('investigate', request);
  assert.equal(repeated.results[0].text, data.results[0].text);
});

test('batch preserves dense source, reports EOF as complete and pages longer reads', timeout, async t => {
  const f = fixture(t);
  const client = await connect(t, f);
  const file = 'notes.md';
  const line = 'dense content '.repeat(35) + 'end';
  writeFileSync(join(f.root, file), line);
  const input = { operations: [{ op: 'read', file, start: 1, end: 200 }] };
  const short = await client.get('batch', input);
  assert.equal(short.operations[0].status, 'complete');
  assert.equal(short.excerpts[0].text, line);
  writeFileSync(join(f.root, file), Array(100).fill(line).join('\n'));
  const long = await client.get('batch', input);
  assert.equal(long.operations[0].status, 'partial');
  assert.equal(long.operations[0].data.nextLine, long.excerpts[0].end + 1);
});

for (const [file, body, task, evidence] of [
  ['orders.py', 'def checkout(order):\n    amount = invoice_total(order)\n    return amount', 'checkout invoice_total', 'invoice_total'],
  ['orders.js', 'export function checkout(order) {\n  const amount = invoiceTotal(order);\n  return amount;\n}', 'checkout invoiceTotal', 'invoiceTotal'],
  ['orders.sql', 'create function checkout() returns integer as $$\nbegin\n\n  return invoice_total();\nend $$ language plpgsql;', 'checkout invoice_total', 'invoice_total']
]) test('automatic evidence in ' + file + ' covers nested hits only once', timeout, async t => {
  const f = fixture(t);
  const root = join(f.temp, 'shop');
  createFixture(root, { ['src/'+file]:body });
  const client = await connect(t, f, { cwd:join(root,'src'), args:[entry,'--auto'] });
  const result = await client.get('investigate',{task:task+' absent_symbol'});
  assert.equal(result.results.length,1);
  assert.ok(result.results[0].text.includes(evidence));
  assert.ok(result.results[0].text.includes('return'));
  assert.deepEqual(result.unmatched,['absent_symbol']);
  assert.deepEqual(result.unreturned,[]);
});

test('budget omissions differ from unmatched terms',timeout,async t=>{
  const f=fixture(t);
  const root=join(f.temp,'many');
  createFixture(root,Object.fromEntries(Array.from({length:8},(_,i)=>['src/'+i+'.js',
    'const checkoutExtra = 2;\ncheckout'+i+'("'+ 'x'.repeat(510)+'");'])));
  const client=await connect(t,f,{cwd:root,args:[entry,'--auto']});
  const result=await client.get('investigate',{task:'checkout0 checkout1 checkout2 checkout3 checkout4 checkout5 checkout6 checkout7',bytes:2000});
  assert.equal(result.unmatched.length,0);
  assert.equal(result.unreturned.length+result.results.length,8);
  assert.ok(result.unreturned.length>0);
  assert.ok(Buffer.byteLength(JSON.stringify({ok:true,data:result}))<=2000);
});

test('small multi-hit modules reuse one complete window within the default budget',timeout,async t=>{
  const f=fixture(t);
  const client=await connect(t,f);
  const task='import count';
  const result=await client.get('investigate',{task,scope:['app.mjs']});
  assert.equal(result.results.length,1);
  assert.match(result.results[0].text,/import .*\nexport const count/);
  const next=await client.get('investigate',{task,scope:['app.mjs'],known:[result.results[0].id]});
  assert.equal(next.results[0].reused,true);
});

test('investigation retains a medium SQL function when response space permits',timeout,async t=>{
  const f=fixture(t);
  const root=join(f.temp,'invoices');
  const sql=['create function quote_invoice() returns integer as $$','begin',
    ...Array.from({length:8},(_,i)=>'  -- '+i+' '+ 'example '.repeat(20)),
    '  return checked_total();','end $$ language plpgsql;'].join('\n');
  createFixture(root,{'invoice.sql':sql});
  const client=await connect(t,f,{cwd:root,args:[entry,'--auto']});
  const task='quote_invoice checked_total';
  const result=await client.get('investigate',{task});
  assert.equal(result.results.length,1);
  assert.equal(result.results[0].text,sql);
  assert.ok(Buffer.byteLength(JSON.stringify({ok:true,data:result}))<=3000);
  const repeat=await client.get('investigate',{task, known:[result.results[0].id]});
  assert.equal(repeat.results[0].reused,true);
});
