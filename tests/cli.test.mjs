import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createFixture } from '../benchmarks/repository.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
function profile(t) {
  const home = mkdtempSync(join(tmpdir(), 'agy-core-profile-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: process.env.PATH };
  const config = join(home, '.gemini/config/mcp_config.json');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8', timeout: 20000 });
  return { home, env, config, run };
}

test('CLI refuses to replace customized MCP settings or another executable', t => {
  const { home, config, run } = profile(t);
  mkdirSync(join(home, '.gemini/config'), { recursive: true });
  const original = JSON.stringify({ mcpServers: { 'agy-core': { command: 'other' } } });
  writeFileSync(config, original);
  for (const action of ['connect', 'uninstall']) {
    assert.match(run(action).stderr, /customized/);
    assert.equal(readFileSync(config, 'utf8'), original);
  }
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  writeFileSync(join(home, '.local/bin/agy-core'), 'other');
  assert.match(run('install').stderr, /Another executable/);
});

test('CLI validates a project before switching and checks live MCP health', t => {
  const { home, env, config, run } = profile(t);
  if (spawnSync('agy', ['--version'], { env, cwd: home }).status !== 0) return t.skip('AGY unavailable');
  const native = fileURLToPath(new URL('../scripts/plugin.mjs', import.meta.url));
  const install = spawnSync(process.execPath, [native, 'global-install'], { env, cwd: home, encoding: 'utf8' });
  assert.equal(install.status, 0, install.stderr);
  const first = join(home, 'first project');
  const second = join(home, 'second');
  for (const root of [first, second]) createFixture(root, { 'main.js': 'export const value = 1;' });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.notEqual(run('doctor').status, 0);
  ok('connect', first);
  assert.ok(ok('status').includes(first));
  const saved = readFileSync(config, 'utf8');
  assert.notEqual(run('connect', home).status, 0);
  assert.equal(readFileSync(config, 'utf8'), saved);
  ok('connect', second);
  const report = ok('doctor');
  assert.ok(report.includes(second));
  assert.match(report, /agy_health OK/);
  ok('uninstall');
  assert.match(ok('status'), /Plugin: absent/);
  assert.ok(!existsSync(config) || !JSON.parse(readFileSync(config)).mcpServers?.['agy-core']);
});

test('empty config enables automatic mode, malformed JSON stays untouched', t => {
  const { home, env, config, run } = profile(t);
  if (spawnSync('agy', ['--version'], { env, cwd: home }).status !== 0) return t.skip('AGY unavailable');
  mkdirSync(join(home, '.gemini/config'), { recursive: true });
  for (const blank of ['', '  \n']) {
    writeFileSync(config, blank);
    const result = run('connect');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(config)).mcpServers['agy-core'].args[1], '--auto');
  }
  const saved = JSON.parse(readFileSync(config));
  saved.mcpServers.other = { command: 'other', args: ['one'], disabled: true };
  saved.mcpServers['agy-core'].args.splice(1, 1, '--root', home);
  writeFileSync(config, JSON.stringify(saved));
  assert.equal(run('connect').status, 0);
  const updated = JSON.parse(readFileSync(config)).mcpServers;
  assert.equal(updated['agy-core'].args[1], '--auto');
  assert.equal(updated.other.command, 'other');
  writeFileSync(config, '{"mcpServers":');
  assert.match(run('connect').stderr, /Invalid JSON/);
  assert.equal(readFileSync(config, 'utf8'), '{"mcpServers":');
});

test('one global registration serves successive projects without local setup', t => {
  const {home, env, config, run} = profile(t);
  if (spawnSync('agy', ['--version'], { env, cwd: home }).status !== 0) return t.skip('AGY unavailable');
  const native = fileURLToPath(new URL('../scripts/plugin.mjs', import.meta.url));
  const install = spawnSync(process.execPath, [native,'global-install'], { env, cwd: home, encoding:'utf8' });
  assert.equal(install.status,0,install.stderr);
  assert.equal(run('connect').status,0);
  const saved=readFileSync(config,'utf8');
  for (const file of ['main.go','App.java','order.py']) {
    const project=join(home,'repo '+file);
    createFixture(project,{['src/'+file]:'// Example'});
    const report=spawnSync(process.execPath,[cli,'doctor'],{env,cwd:join(project,'src'),encoding:'utf8'});
    assert.equal(report.status,0,report.stderr);
    assert.ok(report.stdout.includes(project));
    assert.match(report.stdout,/agy_health OK/);
    assert.equal(readFileSync(config,'utf8'),saved);
    assert.equal(existsSync(join(project,'.agents')),false);
  }
});

test('update from home probes a disposable project outside the protected managed checkout', t => {
  const {home,env,config}=profile(t);
  if (spawnSync('agy',['--version'],{env,cwd:home}).status!==0) return t.skip('AGY unavailable');
  const source=join(home,'source');
  const managed=join(home,'.local/share/agy-core');
  const invoke=(command,args,cwd=home)=>{
    const result=spawnSync(command,args,{cwd,env,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  const base=join(cli,'..');
  const paths=invoke('git',['ls-files','cli.mjs','scripts','agents','skills','rules','plugin.json','hooks.json','package.json','mcp'],base).trim().split('\n');
  createFixture(source,Object.fromEntries(paths.map(path=>[path,readFileSync(join(base,path),'utf8')])));
  invoke('git',['clone','--quiet',source,managed]);
  // Reuse the already installed SDK rather than contacting npm in a test.
  writeFileSync(join(home,'npm'),'#!/bin/sh\nexec ln -s "$TEST_DEPS" node_modules\n',{mode:0o755});
  env.TEST_DEPS=join(base,'node_modules');
  env.PATH=home+':'+env.PATH;
  const installed=join(managed,'cli.mjs');
  assert.match(invoke(process.execPath,[installed,'update']),/agy_health OK/);
  assert.deepEqual(JSON.parse(readFileSync(config)).mcpServers['agy-core'].args,[join(managed,'mcp/server.mjs'),'--auto']);
  assert.match(invoke(process.execPath,[installed,'doctor']),/idle outside/);
  assert.match(invoke(process.execPath,[installed,'doctor'],source),/agy_health OK/);
  assert.notEqual(spawnSync(process.execPath,[installed,'doctor'],{cwd:managed,env}).status,0);
});
