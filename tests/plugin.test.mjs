import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/plugin.mjs', import.meta.url));
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'agy-lifecycle-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'work');
  mkdirSync(root, 0o700);
  if (spawnSync('agy', ['--version'], { cwd: parent, env: { PATH: process.env.PATH, HOME: parent },
    stdio: ['ignore', 'pipe', 'pipe'] }).status !== 0) {
    t.skip('AGY unavailable');
    return null;
  }
  const agents = join(root, '.agents');
  const installed = join(agents, 'plugins/agy-core');
  const run = (action, ...args) => spawnSync(process.execPath, [helper, action, '--root', root, ...args],
    { cwd: parent, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, HOME: parent, TMPDIR: parent } });
  const json = (...args) => {
    const result = run(...args);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { parent, root, agents, installed, run, json };
}

test('workspace lifecycle strictly validates the bundle and reversibly updates or removes it', t => {
  const f = fixture(t);
  if (!f) return;
  assert.equal(f.json('health').installed, null);
  assert.equal(f.json('install').installed, '0.10.0');
  assert.equal(f.json('health').validation, 'strict passed');
  assert.equal(readdirSync(join(f.installed, 'skills')).length, 12);
  assert.ok(existsSync(join(f.installed, 'agents/agy-independent-reviewer.md')));
  assert.match(f.run('install').stderr, /existing bundle/);
  const manifest = join(f.installed, 'plugin.json');
  const prior = JSON.parse(readFileSync(manifest));
  writeFileSync(manifest, JSON.stringify({ ...prior, version: '0.5.1' }));
  const updated = f.json('update');
  assert.equal(updated.previous, '0.5.1');
  assert.equal(updated.installed, '0.10.0');
  assert.equal(f.json('rollback', '--backup', updated.backup).installed, '0.5.1');
  const removed = f.json('remove');
  assert.equal(f.json('health').installed, null);
  assert.equal(f.json('rollback', '--backup', removed.backup).installed, '0.5.1');
});

test('workspace lifecycle refuses redirected paths, foreign lock, and an unsafe active bundle', t => {
  const f = fixture(t);
  if (!f) return;
  const outside = join(f.parent, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, f.agents);
  assert.equal(f.run('install').status, 1);
  assert.deepEqual(readdirSync(outside), []);
  rmSync(f.agents);
  mkdirSync(f.agents, 0o700);
  mkdirSync(join(f.agents, 'plugins'), 0o700);
  const lock = join(f.agents, 'agy-core-install.lock');
  writeFileSync(lock, 'other operation');
  assert.equal(f.run('install').status, 1);
  assert.equal(readFileSync(lock, 'utf8'), 'other operation');
  rmSync(lock);
  symlinkSync(outside, f.installed);
  assert.equal(f.run('install').status, 1);
  assert.equal(f.run('health').status, 1);
  assert.equal(f.run('rollback', '--backup', '../outside').status, 1);
  assert.deepEqual(readdirSync(outside), []);
});

test('workspace lifecycle ignores PATH aliases that resolve to executable project code', t => {
  const f = fixture(t);
  if (!f) return;
  const wrapper = join(f.parent, 'wrapper');
  const executable = join(f.root, 'agy');
  const marker = join(f.root, 'unexpected-execution');
  mkdirSync(wrapper);
  writeFileSync(executable, '#!/bin/sh\n: > "$HOME/unexpected-execution"\nprintf "9.8.7\\n"\n', { mode: 0o700 });
  symlinkSync(executable, join(wrapper, 'agy'));
  const result = spawnSync(process.execPath, [helper, 'health', '--root', f.root],
    { cwd: f.parent, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 5000,
      env: { PATH: wrapper + ':' + process.env.PATH, HOME: f.root, TMPDIR: f.parent } });
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(JSON.parse(result.stdout).cli, '9.8.7');
  assert.equal(existsSync(marker), false);
});

test('rollback and health reject nested links before AGY can discover them', t => {
  const f = fixture(t);
  if (!f) return;
  f.json('install');
  const { backup } = f.json('update');
  const external = join(f.parent, 'outside.md');
  writeFileSync(external, '# External rule');
  const rules = join(f.agents, 'agy-core-backups', backup, 'bundle/rules/AGENTS.md');
  rmSync(rules);
  symlinkSync(external, rules);
  assert.match(f.run('rollback', '--backup', backup).stderr, /Unsafe/);
  assert.equal(f.json('health').installed, '0.10.0');
  const activeRule = join(f.installed, 'rules/AGENTS.md');
  rmSync(activeRule);
  symlinkSync(external, activeRule);
  assert.match(f.run('health').stderr, /Unsafe/);
  assert.equal(f.json('remove').installed, null);
  assert.equal(readFileSync(external, 'utf8'), '# External rule');
});

test('native global installation stages only the bundle and updates discovery in a disposable AGY profile', t => {
  const f = fixture(t);
  if (!f) return;
  const environment = { PATH: process.env.PATH, HOME: f.parent, TMPDIR: f.parent };
  const options = { cwd: f.root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: environment, timeout: 15000 };
  for (let i = 0; i < 2; i++) {
    const installed = spawnSync(process.execPath, [helper, 'global-install'], options);
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(JSON.parse(installed.stdout).installed, '0.10.0');
  }
  const listing = spawnSync('agy', ['plugin', 'list', '--json'], options);
  assert.equal(listing.status, 0, listing.stderr);
  const [record] = JSON.parse(listing.stdout);
  assert.equal(record.enabled, true);
  assert.equal(record.skills.length, 12);
  assert.deepEqual(record.agents, ['agy-independent-reviewer']);
  assert.ok(record.path.startsWith(f.parent + '/'));
  assert.ok(existsSync(join(record.path, 'scripts/task.mjs')));
  for (const path of ['.git', '.checkpoints', 'tests', 'benchmarks']) assert.ok(!existsSync(join(record.path, path)));
  assert.equal(spawnSync('agy', ['plugin', 'uninstall', 'agy-core'], options).status, 0);
  assert.deepEqual(JSON.parse(spawnSync('agy', ['plugin', 'list', '--json'], options).stdout), []);
});
