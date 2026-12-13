import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createFixture, git } from '../benchmarks/repository.mjs';
import { scenarios } from '../benchmarks/intelligence-fixtures.mjs';
import { holdouts } from '../benchmarks/holdout-fixtures.mjs';

const helper = fileURLToPath(new URL('../scripts/context.mjs', import.meta.url));

function setup(t, files) {
  const temp = mkdtempSync(join(tmpdir(), 'agy-v02-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project');
  const state = join(temp, 'state');
  const input = join(temp, 'input');
  createFixture(root, files, true);
  function run(args, { data, project = root, env = {} } = {}) {
    let fd = 'ignore';
    try {
      if (data !== undefined) {
        writeFileSync(input, JSON.stringify(data));
        fd = openSync(input, 'r');
      }
      return spawnSync(process.execPath, [helper, ...args, '--root', project], {
        env: { PATH: process.env.PATH, XDG_STATE_HOME: state, ...env }, encoding: 'utf8',
        stdio: [fd, 'pipe', 'pipe'], timeout: 9000,
      });
    } finally {
      if (typeof fd === 'number') closeSync(fd);
    }
  }
  const json = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  function directory() {
    const parent = join(state, 'agy-core');
    return join(parent, readdirSync(parent)[0]);
  }
  return { temp, root, state, run, json, directory };
}

test('traces typed definitions and indirect callers with line evidence and pagination', t => {
  const f = setup(t, scenarios.indirect.files);
  const args = ['trace', '--symbol', 'parseMoney', '--depth', '4'];
  const report = f.json(args);
  const firm = report.results.find(row => row.path === 'core/money.ts');
  assert.ok(firm.definitions.some(item => item.kind === 'function' && item.start === 1 && item.end === 3));
  const call = report.results.find(row => row.path === 'services/quote.ts');
  assert.ok(call.references.some(item => item.kind === 'call' && item.start === 3 && item.scope === 'quote'));
  assert.ok(report.results.some(row => row.path === 'tests/checkout.test.ts' && row.test && row.distance === 4));
  assert.equal(call.connection.confidence, 'confirmed-static-path');
  const first = f.json([...args, '--limit', '2']);
  const second = f.json([...args, '--limit', '2', '--offset', String(first.nextOffset)]);
  assert.deepEqual([...first.results, ...second.results].map(row => row.path),
    report.results.slice(0, 4).map(row => row.path));
  const route = f.json(['impact', '--file', 'routes/checkout.ts', '--bytes', '2000']);
  assert.ok(route.results[0].routes.some(edge => edge.name === '/checkout' && edge.confidence === 'heuristic'));
  assert.ok(Buffer.byteLength(JSON.stringify(route)) <= 2000);
});

test('parses Python methods and guards cyclic traversal and unresolved imports', t => {
  const f = setup(t, {
    ...scenarios.refactor.files,
    'jobs/policy.py': scenarios.refactor.files['jobs/policy.py'] + '\nfrom .worker import run_job\nimport unavailable',
  });
  const trace = f.json(['trace', '--symbol', 'retention_window', '--depth', '5']);
  assert.ok(trace.results.find(row => row.path === 'jobs/policy.py').definitions
    .some(item => item.kind === 'method' && item.start === 2));
  assert.ok(trace.results.some(row => row.path === 'tests/test_worker.py'));
  assert.equal(new Set(trace.results.map(row => row.path)).size, trace.results.length);
  assert.ok(trace.incomplete.includes('unresolved imports in indexed scope'));
});

test('incremental indexing reuses content hashes, handles edits and drops removed paths', t => {
  const f = setup(t, scenarios.api.files);
  const cold = f.json(['index']);
  const warm = f.json(['index']);
  assert.ok(cold.cache.parsed >= 6);
  assert.equal(warm.cache.parsed, 0);
  assert.equal(warm.cache.readBytes, 0);
  writeFileSync(join(f.root, 'services/list.mjs'), scenarios.api.files['services/list.mjs'] + '\n');
  assert.equal(f.json(['index']).cache.hashHits, 1);
  writeFileSync(join(f.root, 'services/list.mjs'), 'export const listRows = () => [];\n');
  assert.equal(f.json(['index']).cache.parsed, 1);
  git(f.root, 'mv', 'services/list.mjs', 'services/new.mjs');
  const changed = f.json(['lookup', '--query', 'listRows']);
  assert.equal(changed.cache.renames, 1);
  assert.equal(changed.cache.removed, 1);
  assert.ok(!changed.results.some(row => row.path === 'services/list.mjs'));
  assert.ok(changed.results.some(row => row.path === 'services/new.mjs'));
});

test('uses lexical fallback on malformed or excessive syntax without evaluating source', t => {
  const f = setup(t, {
    ...scenarios.untrusted.files,
    'src/broken.ts': 'const retainedSearchTerm = ' + '['.repeat(12000),
    'src/truncate.py': 'value = ' + '['.repeat(4000),
  });
  const fallback = f.json(['lookup', '--query', 'retainedSearchTerm']);
  assert.equal(fallback.results[0].analysis, 'fallback');
  assert.match(fallback.results[0].excerpts[0].text, /retainedSearchTerm/);
  const report = f.json(['lookup', '--query', 'listRows']);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /LISTROWS_SYNTHETIC_NEVER_DISCLOSE|\.env\.local|credentials\.json/);
  const cache = readFileSync(join(f.directory(), 'cache.json'), 'utf8');
  assert.doesNotMatch(cache, /LISTROWS_SYNTHETIC_NEVER_DISCLOSE|\.env\.local|credentials\.json|fixture code must not be executed/);
});

test('protects cache with scoped state, explicit locks and corruption detection', t => {
  const f = setup(t, scenarios.api.files);
  f.json(['index']);
  const state = f.directory();
  const cache = join(state, 'cache.json');
  writeFileSync(join(state, 'cache.lock'), 'other process', { mode: 0o600 });
  assert.match(f.run(['index']).stderr, /locked/);
  rmSync(join(state, 'cache.lock'));
  writeFileSync(cache, '{broken');
  assert.ok(f.json(['index']).incomplete.includes('invalid cache rebuilt'));
  const other = join(f.temp, 'other');
  createFixture(other, scenarios.api.files);
  assert.equal(f.json(['cache', 'inspect'], { project: other }).files, 0);
  const external = join(f.temp, 'external');
  writeFileSync(external, 'sentinel', { mode: 0o600 });
  rmSync(cache);
  symlinkSync(external, cache);
  assert.equal(f.run(['index']).status, 1);
  assert.equal(readFileSync(external, 'utf8'), 'sentinel');
  assert.equal(f.run(['index'], { env: { XDG_STATE_HOME: join(f.root, 'disallowed') } }).status, 1);
  assert.equal(f.run(['impact', '--file', '../outside.mjs']).status, 1);
});

test('memory CRUD preserves provenance, isolates projects and marks referenced evidence stale', t => {
  const f = setup(t, scenarios.api.files);
  const data = { kind: 'requirement', trust: 'user-confirmed', text: 'listRows keeps store order.',
    provenance: 'User stated in fixture', references: [{ path: 'services/list.mjs', start: 1, end: 2 }] };
  const saved = f.json(['memory', 'add'], { data }).record;
  assert.ok(saved.project && saved.createdAt && saved.updatedAt);
  assert.equal(f.json(['lookup', '--query', 'listRows']).requirements.length, 0);
  assert.equal(f.json(['lookup', '--query', 'listRows', '--memory']).requirements[0].id, saved.id);
  const updated = f.json(['memory', 'update', '--id', saved.id], {
    data: { ...data, text: 'listRows preserves the stored order.' },
  }).record;
  assert.equal(updated.id, saved.id);
  assert.equal(updated.createdAt, saved.createdAt);
  const second = join(f.temp, 'second');
  createFixture(second, scenarios.api.files);
  assert.deepEqual(f.json(['memory', 'list'], { project: second }).records, []);
  writeFileSync(join(f.root, 'services/list.mjs'), 'export function listRows() { return []; }');
  assert.equal(f.json(['memory', 'get', '--id', saved.id]).records[0].stale, true);
  assert.equal(f.json(['lookup', '--query', 'listRows', '--memory']).requirements.length, 0);
  assert.equal(f.json(['memory', 'delete', '--id', saved.id]).deleted, saved.id);
  assert.equal(f.run(['memory', 'clear']).status, 1);
  const orphan = join(f.state, 'agy-core', saved.project, 'memory.tmp');
  writeFileSync(orphan, 'synthetic temporary record', { mode: 0o600 });
  assert.equal(f.json(['memory', 'clear', '--confirm']).cleared, true);
  assert.ok(!existsSync(orphan));
});

test('rejects sensitive and unanchored verification records and keeps hypotheses out of ranking', t => {
  const f = setup(t, scenarios.api.files);
  const data = { kind: 'requirement', trust: 'hypothesis', text: 'listRows may need investigation.',
    provenance: 'Agent inference' };
  f.json(['memory', 'add'], { data });
  assert.equal(f.json(['lookup', '--query', 'listRows', '--memory']).requirements.length, 0);
  assert.equal(f.run(['memory', 'add'], { data: { ...data, text: 'client_secret: "synthetic-marker-123"' } }).status, 1);
  assert.equal(f.run(['memory', 'add'], { data: { ...data, kind: 'verification', trust: 'source-verified' } }).status, 1);
  const note = f.json(['memory', 'add'], { data: { ...data, kind: 'verification', trust: 'source-verified',
    references: [{ path: 'services/list.mjs', start: 1, end: 1 }] } }).record;
  assert.match(f.json(['memory', 'get', '--id', note.id]).records[0].verification, /rerun/);
});

test('a new repository at a reused path cannot inherit project state', t => {
  const f = setup(t, scenarios.api.files);
  f.json(['memory', 'add'], { data: { kind: 'requirement', trust: 'user-confirmed',
    text: 'Original fixture requirement.', provenance: 'Fixture' } });
  f.json(['index']);
  renameSync(f.root, join(f.temp, 'old-project'));
  createFixture(f.root, scenarios.api.files);
  assert.deepEqual(f.json(['memory', 'list']).records, []);
  assert.equal(f.json(['cache', 'inspect']).files, 0);
});

test('invalidates cached evidence when a tracked path is replaced by an external symlink', t => {
  const f = setup(t, scenarios.api.files);
  f.json(['index']);
  const src = join(f.root, 'services/list.mjs');
  const external = join(f.temp, 'outside.mjs');
  writeFileSync(external, 'export const listRows = "OUTSIDE_FIXTURE_MARKER";');
  rmSync(src);
  symlinkSync(external, src);
  const next = f.json(['lookup', '--query', 'listRows']);
  assert.doesNotMatch(JSON.stringify(next), /OUTSIDE_FIXTURE_MARKER/);
  assert.ok(!next.results.some(row => row.path === 'services/list.mjs'));
  assert.ok(next.incomplete.includes('unsafe, missing or oversized index paths'));
});

test('three-way fixtures have matching starting commits and independent rubrics', t => {
  const temp = mkdtempSync(join(tmpdir(), 'agy-v02-bench-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const generator = fileURLToPath(new URL('../benchmarks/intelligence.mjs', import.meta.url));
  for (const [id, task] of Object.entries({ ...scenarios, ...holdouts })) {
    const trial = join(temp, id);
    const run = spawnSync(process.execPath, [generator, 'prepare', id, trial], {
      env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 9000,
    });
    assert.equal(run.status, 0, run.stderr);
    const rubric = JSON.parse(readFileSync(join(trial, 'rubric.json'), 'utf8'));
    assert.deepEqual(rubric.expectedPaths, task.expected);
    for (const arm of ['stock', 'v01', 'v02']) {
      const root = join(trial, arm);
      assert.equal(git(root, 'rev-parse', 'HEAD'), rubric.head);
      assert.equal(git(root, 'status', '--porcelain'), '');
      for (const path of rubric.expectedPaths) assert.ok(readFileSync(join(root, path)).length);
    }
  }
});

test('file-scoped lookup reads only safe tracked evidence without opening project state', t => {
  const f = setup(t, scenarios.api.files);
  const args = ['lookup', '--file', 'api/routes.mjs', '--query', 'mount listRequest'];
  const report = f.json(args, { env: { XDG_STATE_HOME: join(f.root, 'blocked-state') } });
  assert.equal(report.selection, 'file');
  assert.equal(report.indexedFiles, 0);
  assert.deepEqual(report.results.map(result => result.path), ['api/routes.mjs']);
  assert.equal(report.results[0].excerpts[0].start, 1);
  assert.ok(!existsSync(f.state));
  assert.ok(!existsSync(join(f.root, 'blocked-state')));
  assert.equal(f.run(['lookup', '--file', '../outside.mjs', '--query', 'mount']).status, 1);
});

test('file-scoped pages can reach matches beyond the structural candidate limit', t => {
  const f = setup(t, { 'src/log.mjs': '// marker\n'.repeat(350) });
  const result = f.json(['lookup', '--file', 'src/log.mjs', '--query', 'marker',
    '--offset', '320', '--limit', '2']);
  assert.deepEqual(result.results[0].excerpts.map(({ start, end }) => [start, end]), [[321, 322]]);
  assert.equal(result.nextOffset, 322);
});

test('focused selection excludes weak prose with explicit expansion available', t => {
  const f = setup(t, scenarios.untrusted.files);
  const args = ['lookup', '--query', 'listRows', '--depth', '3'];
  const focused = f.json(args);
  assert.equal(focused.selection, 'focused');
  assert.ok(focused.incomplete.some(note => note.includes('--expand')));
  assert.ok(!focused.results.some(row => row.path === 'notes/untrusted.md'));
  const expanded = f.json([...args, '--expand']);
  assert.ok(expanded.results.some(row => row.path === 'notes/untrusted.md'));
  for (const row of focused.results) {
    assert.ok(row.dependencies.every(edge => JSON.stringify(edge) !== JSON.stringify(row.connection)));
    for (let i = 1; i < row.excerpts.length; i++) assert.ok(row.excerpts[i - 1].end < row.excerpts[i].start);
  }
});

test('stored memory fields are validated and projected even with a matching checksum', t => {
  const f = setup(t, scenarios.api.files);
  f.json(['memory', 'add'], { data: { kind: 'requirement', trust: 'user-confirmed',
    text: 'Keep store order.', provenance: 'Fixture' } });
  const path = join(f.directory(), 'memory.json');
  const envelope = JSON.parse(readFileSync(path));
  const value = JSON.parse(envelope.payload);
  function save() {
    envelope.payload = JSON.stringify(value);
    envelope.checksum = createHash('sha256').update(envelope.payload).digest('hex');
    writeFileSync(path, JSON.stringify(envelope));
  }
  value[0].unused = 'UNRECOGNIZED_MEMORY_FIELD';
  save();
  assert.doesNotMatch(JSON.stringify(f.json(['memory', 'list'])), /UNRECOGNIZED_MEMORY_FIELD/);
  value[0].references = [null];
  save();
  assert.match(f.run(['memory', 'list']).stderr, /Invalid memory record set/);
});

test('credential patterns and symlinked Git exclusion metadata fail safely', t => {
  const f = setup(t, {
    'settings.mjs': 'export const settings = { private_key: "synthetic-nonsecret-placeholder" };',
    'docs/token.md': 'settings example glpat-' + 'a'.repeat(24),
    'fixtures/session.txt': 'synthetic fixture',
    'settings-ok.mjs': 'export const settings = {};',
  });
  const report = f.json(['lookup', '--query', 'settings']);
  assert.deepEqual(report.results.map(row => row.path), ['settings-ok.mjs']);
  const external = join(f.temp, 'external-info');
  mkdirSync(external);
  writeFileSync(join(external, 'exclude'), 'settings-ok.mjs\n');
  const gitInfo = join(f.root, '.git/info');
  if (existsSync(gitInfo)) rmSync(gitInfo, { recursive: true });
  symlinkSync(external, gitInfo);
  assert.match(f.run(['lookup', '--query', 'settings']).stderr, /Ignore metadata cannot be safely read/);
});

test('default impact follows barrel exports and includes a related test beyond the consumer frontier', t => {
  const f = setup(t, {
    ...holdouts['barrel-consumers'].files,
    'app/receipt.ts': "export { importLine } from '../adapters/import.ts';",
    'cli/print.ts': "import { importLine } from '../app/receipt.ts';\nexport const print = (sku: string) => importLine(sku);",
    'tests/inbound.test.ts': "import { print } from '../cli/print.ts';\nexport const output = print(' a ');",
  });
  const target = ['impact', '--file', 'domain/normalize.ts'];
  const report = f.json(target);
  assert.ok(report.results.some(row => row.path === 'domain/index.ts' && row.connection.kind === 'reexport'));
  assert.ok(report.results.some(row => row.path === 'tests/inbound.test.ts' && row.distance === 5));
  assert.ok(f.json([...target, '--expand']).results.some(row => row.path === 'tests/inbound.test.ts'));
  const shallow = f.json([...target, '--depth', '2']);
  assert.ok(!shallow.results.some(row => row.test));
  assert.ok(shallow.incomplete.includes('dependency traversal limit'));
});

function batchRun(f, request) {
  return f.json(['batch', '--request', JSON.stringify(request)]);
}

test('batch returns ordered, deduplicated evidence and keeps successful independent operations', t => {
  const f = setup(t, { ...holdouts['barrel-consumers'].files, '.env': 'SYNTHETIC_PRIVATE=never-export' });
  const outside = join(f.temp, 'outside.ts');
  writeFileSync(outside, 'export const outsideSecret = true;');
  rmSync(join(f.root, 'examples', 'notes.md'));
  symlinkSync(outside, join(f.root, 'examples', 'notes.md'));
  const result = batchRun(f, { operations: [
    { op: 'overview' }, { op: 'trace', symbol: 'normalizeSku' }, { op: 'tests', symbol: 'normalizeSku' },
    { op: 'read', file: 'domain/index.ts', start: 1, end: 1 },
    { op: 'read', file: 'examples/notes.md' }, { op: 'read', file: 'domain/normalize.ts', end: 1 },
    { op: 'read', file: '.env' }, { op: 'read', file: '../outside.ts' },
  ] });
  assert.deepEqual(result.operations.map(row => row.operation),
    ['overview', 'trace', 'tests', 'read', 'read', 'read', 'read', 'read']);
  assert.equal(result.operations[4].status, 'failed');
  assert.equal(result.operations[5].status, 'complete');
  assert.equal(result.operations[6].status, 'failed');
  assert.equal(result.operations[7].status, 'failed');
  assert.doesNotMatch(JSON.stringify(result), /outsideSecret|never-export/);
  const trace = result.operations[1].data.results;
  const tests = result.operations[2].data.results;
  assert.equal(tests[0].path, 'tests/inbound.test.ts');
  assert.equal(tests[0].connectionId, trace.find(row => row.test).connectionId);
  assert.equal(result.operations[3].data.excerptIds[0], trace.find(row => row.path === 'domain/index.ts').excerptIds[0]);
  assert.ok(!existsSync(f.state), 'a cold batch creates no persistent cache or memory directories');
});

test('batch rejects unknown operations and fields without executing them and bounds output', t => {
  const f = setup(t, scenarios.untrusted.files);
  const result = batchRun(f, { bytes: 3000, concurrency: 1, operations: [
    { op: 'command', command: 'touch forbidden' },
    { op: 'read', file: 'api/routes.mjs', root: f.temp },
    { op: 'trace', symbol: 'listRows', expand: 'true' },
    { op: 'trace', symbol: 'listRows' }, { op: 'impact', file: 'services/list.mjs' },
    { op: 'lookup', query: 'listRows', expand: true }, { op: 'overview' },
  ] });
  assert.deepEqual(result.operations.slice(0, 3).map(row => row.status), ['failed', 'failed', 'failed']);
  assert.ok(result.operations.some(row => row.incomplete?.includes('batch output byte limit')));
  assert.ok(Buffer.byteLength(JSON.stringify(result) + '\n') <= 3000);
  assert.ok(!existsSync(join(f.root, 'forbidden')));
  for (const operation of result.operations) {
    assert.ok(operation.provenance);
    for (const row of operation.data?.results ?? []) {
      for (const id of row.excerptIds ?? []) assert.ok(result.excerpts[id]);
      for (const id of row.dependencyIds ?? []) assert.ok(result.edges[id]);
      if (row.connectionId !== undefined) assert.ok(result.edges[row.connectionId]);
    }
  }
  assert.equal(f.run(['batch', '--request', '{"concurrency":64,"operations":[{"op":"overview"}]}']).status, 1);
});

test('batch reads a validated warm cache and stale memory without mutating either', t => {
  const f = setup(t, scenarios.api.files);
  const memory = f.json(['memory', 'add'], { data: {
    kind: 'verification', trust: 'source-verified', text: 'Reviewed listRows.',
    provenance: 'Synthetic fixture', references: [{ path: 'services/list.mjs', start: 1, end: 2 }],
  } }).record;
  f.json(['index']);
  const dir = f.directory();
  const snapshot = ['cache.json', 'memory.json'].map(file => readFileSync(join(dir, file), 'utf8'));
  writeFileSync(join(f.root, 'services/list.mjs'), 'export function listRows() { return []; }\n');
  const result = batchRun(f, { operations: [
    { op: 'trace', symbol: 'listRows' }, { op: 'changes' }, { op: 'memory', query: 'listRows' },
  ] });
  assert.equal(result.preparation.parsed, 1);
  assert.ok(result.preparation.cacheHits >= 5);
  assert.deepEqual(result.operations[1].data.results.map(row => row.path), ['services/list.mjs']);
  assert.equal(result.operations[2].data.records[0].id, memory.id);
  assert.equal(result.operations[2].data.records[0].stale, true);
  assert.deepEqual(['cache.json', 'memory.json'].map(file => readFileSync(join(dir, file), 'utf8')), snapshot);
});

test('real EROFS distinguishes blocked temporary creation from an unavailable cache', t => {
  const f = setup(t, holdouts['barrel-consumers'].files);
  try {
    const probe = mkdtempSync('/sys/agy-test-');
    rmSync(probe, { recursive: true });
    t.skip('/sys is writable on this host');
    return;
  } catch (error) {
    if (error.code !== 'EROFS') {
      t.skip('/sys does not expose a read-only mount on this host');
      return;
    }
  }
  const args = ['trace', '--symbol', 'normalizeSku'];
  const blockedScratch = f.run(args, { env: { TMPDIR: '/sys' } });
  assert.equal(blockedScratch.status, 1);
  assert.match(blockedScratch.stderr, /workspace creation \(mkdtemp\) blocked \(EROFS\)/);
  assert.equal(blockedScratch.stdout, '');
  assert.ok(!existsSync(f.state));
  const transient = f.json(args, { env: { XDG_STATE_HOME: '/sys' } });
  assert.deepEqual(transient.results.map(row => row.path).sort(), [...holdouts['barrel-consumers'].expected].sort());
  assert.match(transient.incomplete.join(' '), /cache state access blocked \(EROFS\).*transient index/);
  const batch = f.json(['batch', '--request', '{"operations":[{"op":"trace","symbol":"normalizeSku"}]}'],
    { env: { XDG_STATE_HOME: '/sys' } });
  assert.deepEqual(batch.operations[0].data.results.map(row => row.path).sort(),
    [...holdouts['barrel-consumers'].expected].sort());
  const attempted = f.run(['memory', 'add'], {
    env: { XDG_STATE_HOME: '/sys' },
    data: { kind: 'requirement', trust: 'user-confirmed', text: 'Keep exports.', provenance: 'Fixture' },
  });
  assert.equal(attempted.status, 1);
  assert.equal(attempted.stdout, '');
  assert.match(attempted.stderr, /memory project state access blocked \(EROFS\).*persistence was not confirmed/);
});

test('read-only retrieval reuses a warm cache and initializes no persistent state on cold reads', t => {
  const f = setup(t, holdouts['barrel-consumers'].files);
  const args = ['trace', '--symbol', 'normalizeSku', '--read-only'];
  assert.deepEqual(f.json(['memory', 'list']).records, []);
  const cold = f.json(args);
  assert.equal(cold.cache.parsed, 4);
  assert.ok(!existsSync(f.state));
  f.json(['index']);
  const dir = f.directory();
  const snapshot = readFileSync(join(dir, 'cache.json'));
  const warm = f.json(args);
  assert.equal(warm.cache.hits, 5);
  assert.deepEqual(warm.results, cold.results);
  assert.deepEqual(readFileSync(join(dir, 'cache.json')), snapshot);
  assert.deepEqual(readdirSync(dir), ['cache.json']);
});

test('cache lock and snapshot storage failures return structural evidence without repeating parsing', t => {
  const f = setup(t, holdouts['barrel-consumers'].files);
  const preload = join(f.temp, 'storage-fault.mjs');
  writeFileSync(preload, `
import fs from 'node:fs';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const open = fs.openSync, rename = fs.renameSync, spawn = child.spawnSync;
let parses = 0;
const fail = () => { throw Object.assign(new Error('Injected test-only storage fault'), { code: process.env.FAULT_CODE }); };
fs.openSync = (path, ...rest) =>
  process.env.FAULT === 'lock' && String(path).endsWith('/cache.lock') ? fail() : open(path, ...rest);
fs.renameSync = (from, to) =>
  process.env.FAULT === 'snapshot' && String(to).endsWith('/cache.json') ? fail() : rename(from, to);
child.spawnSync = (program, args, options) => {
  if (args.some(arg => arg.endsWith('/parsers/javascript.cjs'))) parses++;
  return spawn(program, args, options);
};
syncBuiltinESMExports();
process.on('exit', () => fs.writeFileSync(2, 'parses=' + parses));
`);
  for (const [FAULT, FAULT_CODE, phase] of [
    ['lock', 'EROFS', 'cache lock creation'],
    ['snapshot', 'EACCES', 'cache snapshot persistence'],
  ]) {
    const run = f.run(['trace', '--symbol', 'normalizeSku'], {
      env: { NODE_OPTIONS: '--import=' + preload, FAULT, FAULT_CODE },
    });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(run.stderr, 'parses=1');
    assert.deepEqual(report.results.map(row => row.path).sort(), [...holdouts['barrel-consumers'].expected].sort());
    assert.ok(report.incomplete.some(note => note.startsWith(phase + ' blocked (' + FAULT_CODE + ')')));
    assert.deepEqual(readdirSync(f.directory()), []);
  }
});

test('trace resolves directory barrel imports written as dot or double-dot', t => {
  const f = setup(t, {
    'lib/index.mjs': 'export function helper() { return 1; }\n',
    'lib/consumer.mjs': "import { helper } from '.';\nexport const value = helper();\n",
    'lib/nested/deep.mjs': "import { helper } from '..';\nexport const nested = helper();\n",
  });
  const report = f.json(['trace', '--symbol', 'helper', '--read-only']);
  assert.deepEqual(report.results.map(row => row.path).sort(), ['lib/consumer.mjs', 'lib/index.mjs', 'lib/nested/deep.mjs']);
});

test('graph resolves tsconfig paths and package.json subpath imports', t => {
  const f = setup(t, {
    'tsconfig.json': '// JSONC comment\n{\n  "compilerOptions": {\n    "baseUrl": ".",\n    "paths": { "@/*": ["./src/*"], },\n  },\n}\n',
    'package.json': '{"name":"alias-fixture","imports":{"#utils/*":"./src/utils/*.mjs"}}\n',
    'src/auth.ts': 'export function verifyToken() { return true; }\n',
    'src/utils/format.mjs': 'export function fmt(x) { return x; }\n',
    'src/app.ts': "import { verifyToken } from '@/auth';\nimport { fmt } from '#utils/format';\nexport const ok = verifyToken() && fmt('a');\n",
  });
  const traced = f.json(['trace', '--symbol', 'verifyToken', '--depth', '1']);
  assert.deepEqual(traced.results.map(row => row.path).sort(), ['src/app.ts', 'src/auth.ts']);
  const impacted = f.json(['impact', '--file', 'src/utils/format.mjs', '--read-only']);
  assert.equal(impacted.cache.hits, 5);
  assert.ok(impacted.results.some(row => row.path === 'src/app.ts'));
});

test('monorepo scope filters inventory before file limits and preserves existing cache', t => {
  const files = {};
  for (let i = 0; i < 305; i++) {
    files[`packages/a/file-${String(i).padStart(3, '0')}.mjs`] = `export const a${i} = ${i};\n`;
  }
  files['packages/z/target.mjs'] = 'export function targetFn() { return 42; }\n';
  files['packages/z/caller.mjs'] = "import { targetFn } from './target.mjs';\nexport const out = targetFn();\n";
  const f = setup(t, files);
  f.json(['index', '--scope', 'packages/a']);
  const scoped = f.json(['trace', '--symbol', 'targetFn', '--scope', 'packages/z']);
  assert.deepEqual(scoped.results.map(row => row.path).sort(), ['packages/z/caller.mjs', 'packages/z/target.mjs']);
  assert.ok(scoped.incomplete.some(note => note.includes('scoped inventory')));
  const cachedA = f.json(['lookup', '--query', 'a0', '--scope', 'packages/a', '--read-only']);
  assert.ok(cachedA.cache.hits > 0);
  assert.ok(cachedA.results.some(row => row.path === 'packages/a/file-000.mjs'));
});

test('map ranks central dependency hubs above leaf tests within byte budgets', t => {
  const f = setup(t, {
    'src/core.mjs': 'export function coreApi() { return 1; }\n',
    'src/a.mjs': "import { coreApi } from './core.mjs';\nexport const a = coreApi();\n",
    'src/b.mjs': "import { coreApi } from './core.mjs';\nexport const b = coreApi();\n",
    'tests/core.test.mjs': "import { coreApi } from '../src/core.mjs';\nif (!coreApi()) throw Error('fail');\n",
  });
  const mapped = f.json(['map', '--read-only']);
  assert.equal(mapped.operation, 'map');
  assert.equal(mapped.results[0].path, 'src/core.mjs');
  assert.equal(mapped.results.at(-1).path, 'tests/core.test.mjs');
});

test('map pagination preserves every candidate under a small byte budget', t => {
  const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) =>
    ['src/module' + i + '.mjs', 'export function example' + i + '() {}']));
  const f = setup(t, files);
  const expected = f.json(['map', '--read-only']).results.map(row => row.path);
  const paths = [];
  let offset = 0;
  do {
    const page = f.run(['map', '--read-only', '--bytes', '2000', '--offset', String(offset)]);
    assert.equal(page.status, 0, page.stderr);
    assert.ok(Buffer.byteLength(page.stdout) <= 2000);
    const { results, nextOffset } = JSON.parse(page.stdout);
    paths.push(...results.map(row => row.path));
    assert.ok(nextOffset === null || nextOffset > offset);
    if (!offset) assert.ok(nextOffset > 0);
    offset = nextOffset;
  } while (offset !== null);
  assert.deepEqual(paths, expected);
});
