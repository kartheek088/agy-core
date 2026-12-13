import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

test('npm installer exposes one bin and refuses unrelated executables', t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-install-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL('../npm/install.mjs', import.meta.url));
  const pkg = JSON.parse(readFileSync(new URL('../npm/package.json', import.meta.url)));
  assert.deepEqual(pkg.bin, { 'agy-core': 'install.mjs' });
  const exec = (...args) => spawnSync(process.execPath, [entry, ...args], {
    cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8',
  });
  assert.match(exec('--help').stdout, /npx agy-core install/);
  assert.equal(exec('install', '--unknown').status, 1);
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  const path = join(home, '.local/bin/agy-core');
  writeFileSync(path, 'existing file');
  assert.match(exec('install').stderr, /Existing installation/);
  assert.equal(readFileSync(path, 'utf8'), 'existing file');
});
