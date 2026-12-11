import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { cases, definition } from '../benchmarks/quality-fixtures.mjs';
import { createFixture, git } from '../benchmarks/repository.mjs';

const helper = fileURLToPath(new URL('../scripts/quality.mjs', import.meta.url));

function fixture(t, files = cases.incomplete.files) {
  const base = mkdtempSync(join(tmpdir(), 'agy-quality-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const state = join(base, 'state');
  createFixture(root, files, true);
  const run = (action, request, options = {}) => spawnSync(process.execPath, [
    helper, action, '--root', options.root ?? root, ...(options.noTask ? [] : ['--task', 'quality']),
    ...(request ? ['--request', JSON.stringify(request)] : []),
  ], { env: { PATH: process.env.PATH, XDG_STATE_HOME: options.state ?? state },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 9000 });
  function json(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  return { root, base, state, run, json,
    write: (path, value) => writeFileSync(join(root, path), value + '\n') };
}

test('task revisions preserve original user wording and separate agent interpretations', t => {
  const f = fixture(t);
  const initial = structuredClone(definition);
  initial.items.push({ id: 'guess', kind: 'contract', origin: 'agent', text: 'An unconfirmed contract.' });
  f.json('init', initial);
  const invalid = structuredClone(initial);
  invalid.items[1].origin = 'user';
  assert.match(f.run('revise', invalid).stderr, /provenance is immutable/);
  invalid.items[1].origin = 'agent';
  invalid.items[0].text = 'A different requirement.';
  assert.match(f.run('revise', invalid).stderr, /original user wording/);
  const revised = structuredClone(initial);
  revised.items[0].status = 'superseded';
  revised.items.push({ id: 'replacement', kind: 'acceptance', origin: 'user', text: 'Preserve totals and ordering.' });
  assert.equal(f.json('revise', revised).revision, 1);
  assert.equal(f.json('show').revisions[0].spec.items[0].text, initial.items[0].text);
  assert.deepEqual(f.json('list', undefined, { noTask: true }).tasks.map(row => row.id), ['quality']);
  const gate = f.json('gate');
  assert.equal(gate.status, 'incomplete');
  assert.deepEqual(gate.unfinished.map(row => row.id), ['replacement']);
  assert.equal(gate.interpretations[0].id, 'guess');
  const other = join(f.base, 'other');
  createFixture(other, cases.incomplete.files);
  assert.equal(f.run('show', undefined, { root: other }).status, 1);
  assert.match(f.run('delete', { confirm: false }).stderr, /confirmation/i);
  assert.equal(f.json('delete', { confirm: true }).deleted, 'quality');
  assert.deepEqual(f.json('list', undefined, { noTask: true }).tasks, []);
});

test('read-only audit checks exact visible source refs, deduplicates and calibrates claims', t => {
  const f = fixture(t);
  const unsafe = join(f.base, 'external.mjs');
  writeFileSync(unsafe, 'outside content');
  symlinkSync(unsafe, join(f.root, 'src/alias.mjs'));
  const before = git(f.root, 'status', '--porcelain');
  const [claim] = cases['documentation-distractor'].claims;
  const response = f.json('audit', { findings: [claim, { ...claim }] }, { noTask: true });
  assert.equal(response.findings.length, 1);
  assert.equal(response.findings[0].classification, 'insufficient-evidence');
  assert.equal(response.findings[0].severity, 'none');
  assert.equal(git(f.root, 'status', '--porcelain'), before);
  assert.ok(!existsSync(f.state));
  for (const path of ['../external.mjs', 'src/alias.mjs', '.env', 'missing.mjs']) {
    const rejected = f.run('audit', { findings: [{ ...claim, references: [{ ...claim.references[0], path }] }] },
      { noTask: true });
    assert.equal(rejected.status, 1);
    assert.doesNotMatch(rejected.stderr, /outside content/);
  }
  assert.match(f.run('audit', { findings: [{ ...claim, references: [
    { ...claim.references[0], evidence: 'Invented excerpt' },
  ] }] }, { noTask: true }).stderr, /does not match/);
});

test('review reports staged scope changes, dropped exports and weakened tests as evidence leads', t => {
  const f = fixture(t);
  f.json('init', definition);
  f.write('src/service.mjs', 'export const replacement = 1;');
  f.write('tests/service.test.mjs', 'export const observed = true;');
  f.write('docs/archive.md', 'Unrelated edit.');
  rmSync(join(f.root, 'docs/config.md'));
  git(f.root, 'add', 'src/service.mjs');
  const result = f.json('review');
  assert.equal(result.indexChanged, true);
  assert.ok(result.changes.some(row => row.path === 'src/service.mjs' && row.indexChanged));
  assert.ok(result.changes.some(row => row.scope === 'outside-declared-scope'));
  assert.ok(result.changes.some(row => row.path === 'docs/config.md' && row.kind === 'missing-worktree-file'));
  assert.ok(result.leads.some(row => row.kind === 'export-removed' && row.symbol === 'total'));
  assert.ok(result.leads.some(row => row.kind === 'assertion-call-count-decreased'));
  assert.ok(result.leads.every(row => row.classification === 'review-lead'));
  assert.ok(result.affected.some(row => row.path === 'src/route.mjs'));
});

test('verification executes only a fixed parser and tracks staged, untracked and unsupported inputs', t => {
  const f = fixture(t);
  f.json('init', definition);
  f.write('src/service.mjs', "export function total(amount) { return amount; }\nthrow new Error('must not execute source');");
  const passed = f.json('verify', { check: 'javascript-syntax' });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.exitStatus, 0);
  assert.ok(passed.args.includes('--syntax'));
  assert.ok(passed.startedAt && passed.finishedAt && passed.fingerprint && passed.workspace);
  git(f.root, 'add', 'src/service.mjs');
  assert.equal(f.json('gate').evidence[0].status, 'stale');
  assert.equal(f.json('verify', { check: 'javascript-syntax' }).status, 'passed');
  f.write('src/extra.mjs', 'export const extra = 1;');
  assert.equal(f.json('gate').evidence[0].status, 'stale');
  f.write('unsupported.bin', 'opaque input');
  assert.equal(f.json('gate').evidence[0].status, 'unverified');
  rmSync(join(f.root, 'unsupported.bin'));
  f.write('src/extra.mjs', 'export const extra = ;');
  const failed = f.json('verify', { check: 'javascript-syntax' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.diagnostics[0].path, 'src/extra.mjs');
  assert.equal(failed.diagnostics[0].line, 1);
  assert.equal(f.json('verify', { check: 'project-tests' }).status, 'blocked');
  assert.equal(f.run('verify', { check: 'project-tests', status: 'passed' }).status, 1);
  assert.equal(f.json('verify', { check: 'python-syntax' }).status, 'not-applicable');
});

test('report-only gate never counts syntax as functional proof or self-review as independent', t => {
  const f = fixture(t);
  const spec = structuredClone(definition);
  spec.items[0].status = 'verified';
  spec.items[0].checks = ['javascript-syntax'];
  f.json('init', spec);
  f.json('verify', { check: 'javascript-syntax' });
  f.json('record-review', { kind: 'self', result: 'clear', provenance: 'Fixture self-review',
    summary: 'Reviewed current scope.' });
  const report = f.json('gate');
  assert.equal(report.reportOnly, true);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(report.unsupportedCompletions, ['total']);
  assert.equal(report.review, 'follow-up-required');
  assert.equal(report.requiredChecks.find(check => check.id === 'project-tests').status, 'unverified');
  const agent = readFileSync(new URL('../agents/agy-independent-reviewer.md', import.meta.url), 'utf8');
  assert.match(agent, /commandExecutionPolicy: off/);
  assert.match(agent, /tools:\n  - read_file\n/);
  assert.doesNotMatch(agent, /- (?:run_command|write_file|edit_file)/);
});

test('Python syntax verification captures diagnostics without evaluating module code', t => {
  const f = fixture(t, { ...cases.incomplete.files, 'src/logic.py': 'raise RuntimeError("verify must not execute this")' });
  f.json('init', definition);
  const first = f.json('verify', { check: 'python-syntax' });
  if (first.diagnostics.some(row => row.code === 'python3-unavailable')) {
    t.skip('Python unavailable');
    return;
  }
  assert.equal(first.status, 'passed');
  assert.match(first.executable, /\/python3$/);
  f.write('src/logic.py', 'def broken(:');
  const failed = f.json('verify', { check: 'python-syntax' });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.diagnostics.map(row => [row.path, row.code, row.line]), [
    ['src/logic.py', 'SyntaxError', 1],
  ]);
});
