#!/usr/bin/env node
import { setting } from './scripts/prefetch-setting.mjs';
import { workspaceRoot } from './mcp/workspace.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const base = dirname(self);
const server = join(base, 'mcp/server.mjs');
const link = join(homedir(), '.local/bin/agy-core');
const config = join(homedir(), '.gemini/config/mcp_config.json');
const usage = 'agy-core install | connect [project] | history [session-prefix|--all|--projects|--project=folder] | benchmark | status | doctor | prefetch-on | prefetch-off | update | uninstall';
const node = process.execPath;
const json = path => JSON.parse(readFileSync(path, 'utf8'));

function run(command, ...args) {
  return runAt(base, command, ...args);
}

function runAt(cwd, command, ...args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  if (result.error || result.status !== 0) {
    throw new Error(command + ' ' + args.slice(0, 2).join(' ') + ' failed. ' +
      (result.error?.message ?? result.stderr.trim().slice(-400)));
  }
  return result.stdout.trim();
}

function linked() {
  try { return readlinkSync(link) === self; }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EINVAL') return false;
    throw error;
  }
}

function binding() {
  if (!existsSync(config)) return null;
  const raw = readFileSync(config, 'utf8').trim();
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error('Invalid JSON in ' + config + '. Repair the file before continuing.'); }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(data) || ('mcpServers' in data && !object(data.mcpServers))) {
    throw new Error('Invalid MCP configuration structure in ' + config);
  }
  const entry = data.mcpServers?.['agy-core'];
  if (!entry) return null;
  const args = entry.args;
  const auto = args?.length === 2 && args[1] === '--auto';
  const fixed = args?.length === 3 && args[1] === '--root' && typeof args[2] === 'string';
  if (!Array.isArray(args) || args[0] !== server || (!auto && !fixed) || Object.keys(entry).some(k => !['command','args','disabled'].includes(k))) {
    throw new Error('Existing agy-core MCP configuration is customized or belongs to another checkout. Review ' + config);
  }
  return { auto, root: args[2], enabled: !entry.disabled, currentNode: entry.command === node };
}

function plugin() {
  return (JSON.parse(run('agy', 'plugin', 'list', '--json')) ?? []).find(p => p.name === 'agy-core');
}

async function probe(root, auto = false) {
  const { Client } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  const client = new Client({ name: 'agy-core-doctor', version: json(join(base, 'package.json')).version });
  const transport = new StdioClientTransport({ command: node, args: auto ? [server, '--auto'] : [server, '--root', root], cwd: auto ? process.cwd() : base });
  try {
    await client.connect(transport, { timeout: 8000 });
    const reply = await client.callTool({ name: 'agy_health', arguments: {} }, { timeout: 8000 });
    const health = reply.structuredContent?.data;
    if (auto && !root && health?.repository?.status === 'inactive') {
      console.log('MCP ready, idle outside a standalone Git project.');
      return;
    }
    if (health?.repository?.status !== 'available' || health.stateWrites !== false) {
      throw new Error('MCP health failed. Check that the project has a standalone Git index.');
    }
    if (auto) {
      const { tools } = await client.listTools();
      if (!tools.some(t => t.name === 'agy_investigate')) throw new Error('Missing investigation tool.');
    }
    console.log('agy_health OK (read-only), tracked source paths:', health.repository.trackedSourcePaths);
  } finally { await client.close(); }
}

function enableAuto() {
  const previous = binding();
  if (previous && !previous.enabled) throw new Error('AGY-Core MCP is disabled. Enable it with agy mcp enable agy-core.');
  if (!previous?.auto || !previous.currentNode) run('agy', 'mcp', 'add', 'agy-core', '--', node, server, '--auto');
  const saved = binding();
  if (!saved?.auto || !saved.enabled || !saved.currentNode) throw new Error('Check the active AGY profile.');
  console.log('Automatic MCP enabled. Restart AGY in a trusted Git project.');
}

function install() {
  if (existsSync(link) && !linked()) throw new Error('Another executable exists at ' + link);
  binding();
  run('agy', '--version');
  run('npm', 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund');
  console.log(run(node, 'scripts/plugin.mjs', 'global-install'));
  mkdirSync(dirname(link), { recursive: true });
  if (!linked()) symlinkSync(self, link);
  console.log('Installed', link, '— keep this checkout.');
  enableAuto();
  // The managed checkout lives under .local, which must remain excluded.
  // Verify automatic discovery in a private project without touching user files.
  const project = mkdtempSync('/tmp/agy-probe-');
  try {
    const git = (...args) => runAt(project, '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin',
      'GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null', 'git', ...args);
    git('init', '--quiet', '--template=');
    writeFileSync(join(project, 'probe.js'), 'export const ready = true;\n');
    git('add', '--', 'probe.js');
    console.log(runAt(project, node, self, 'doctor'));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
  if (!process.env.PATH.split(':').includes(dirname(link))) console.log('Add ~/.local/bin to PATH.');
}

async function main([action, ...args]) {
  if (!action || action === '--help') return console.log(usage);
  if (args.length > (['connect','history'].includes(action) ? 1 : 0)) throw new Error(usage);
  if (process.platform !== 'linux' || !process.getuid() || !existsSync('/proc/self/fd') ||
      Number(process.versions.node.split('.')[0]) < 22) throw new Error('Use non-root Linux with procfs and Node 22+.');
  switch (action) {
    case 'prefetch-on':
    case 'prefetch-off':
      console.log('Trusted project source prefetch:', setting(homedir(),action.slice(9))?'enabled':'disabled');
      return;
    case 'benchmark': return (await import('./benchmarks/compare.mjs')).benchmark();
    case 'history': {
      const child = spawnSync('python3', ['-I', '-B', join(base,'diagnostics/history.py'), ...args],
        {stdio:['ignore','inherit','inherit']});
      if (child.error) throw new Error('History requires Python 3 with sqlite3.');
      process.exitCode = child.status ?? 1;
      return;
    }
    case 'install': return install();
    case 'update': {
      if (run('git', 'branch', '--show-current') !== 'main' || run('git', 'status', '--porcelain')) {
        throw new Error('Update requires a clean main checkout. Save your changes first.');
      }
      console.log(run('git', 'pull', '--ff-only', 'origin', 'main'));
      console.log(run(node, self, 'install'));
      return;
    }
    case 'connect': {
      if (!args.length) return enableAuto();
      const root = realpathSync(resolve(args[0]));
      const previous = binding();
      await probe(root);
      run('agy', 'mcp', 'add', 'agy-core', '--', node, server, '--root', root);
      const saved = binding();
      if (!saved?.enabled || !saved.currentNode || saved.root !== root) throw new Error('Check the active AGY profile.');
      if (previous && previous.root !== root) console.log('Replaced user-wide binding for', previous.root);
      console.log('Connected user-wide to', root, '— restart AGY.');
      return;
    }
    case 'status':
    case 'doctor': {
      console.log('Trusted project source prefetch:',setting(homedir())?'enabled':'disabled');
      const native = plugin();
      const mcp = binding();
      console.log('Plugin:', native?.version ?? 'absent', native?.enabled ? 'enabled' : 'inactive');
      const root = mcp?.auto ? workspaceRoot() : mcp?.root;
      console.log('MCP:', mcp?.auto ? 'automatic' : 'fixed', root ?? (mcp ? 'idle' : 'absent'), mcp?.enabled ? 'enabled' : 'inactive');
      if (action === 'status') return;
      if (!native?.enabled || native.version !== json(join(base, 'plugin.json')).version ||
          !native.skills?.includes('agy-engineer') || !native.rules?.includes('AGENTS.md') ||
          !native.hooks?.includes('agy-core-routing')) throw new Error('Install or enable the native plugin.');
      if (!mcp?.enabled || !mcp.currentNode) throw new Error('Run agy-core connect from the intended project.');
      await probe(root, mcp.auto);
      return;
    }
    case 'uninstall': {
      const mcp = binding();
      if (mcp) run('agy', 'mcp', 'remove', 'agy-core');
      if (plugin()) run('agy', 'plugin', 'uninstall', 'agy-core');
      if (linked()) unlinkSync(link);
      if (setting(homedir())) setting(homedir(),'off');
      console.log('Removed user registrations. Checkout and project state retained.');
      return;
    }
    default: throw new Error(usage);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error('AGY-Core:', error.message);
  process.exitCode = 1;
});
