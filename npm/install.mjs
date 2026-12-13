#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

const url = 'https://github.com/kartheek088/agy-core.git';
const release = '6e26bdd6648f7da4f6b08b62af99811e27517d80';
const home = homedir();
const checkout = join(home, '.local/share/agy-core');
const link = join(home, '.local/bin/agy-core');
const usage = 'Usage: npx agy-core install (run inside the Git project to connect)';
const env = { ...process.env };
// npm prepends workspace-local binaries. Never run those as installer helpers.
env.PATH = (env.PATH ?? '').split(':').filter(p => isAbsolute(p) &&
  !p.split('/').includes('node_modules')).join(':');
for (const key of Object.keys(env)) {
  if (/^(GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)|npm_config_(prefix|local_prefix|workspace|workspaces))$/i.test(key)) delete env[key];
}

function run(cwd, command, args, quiet = false) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: 'utf8', timeout: 180000,
    stdio: ['ignore', quiet ? 'pipe' : 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' ' + args[0] + ' failed.');
  return result.stdout?.trim();
}

function prepare() {
  const git = (dir, ...args) => run(dir, 'git', args, true);
  if (!existsSync(checkout)) {
    mkdirSync(dirname(checkout), { recursive: true, mode: 0o700 });
    const stage = mkdtempSync(join(dirname(checkout), '.agy-stage-'));
    try {
      git(home, 'clone', '--quiet', '--no-checkout', '--branch', 'main', url, stage);
      git(stage, 'checkout', '-q', '-B', 'main', release);
      renameSync(stage, checkout);
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }
  if (lstatSync(checkout).isSymbolicLink() || !lstatSync(join(checkout, '.git')).isDirectory() ||
      git(checkout, 'remote', 'get-url', 'origin') !== url ||
      git(checkout, 'branch', '--show-current') !== 'main' ||
      git(checkout, 'status', '--porcelain')) {
    throw new Error('Expected a clean AGY-Core main checkout at ' + checkout);
  }
  const current = git(checkout, 'rev-parse', 'HEAD');
  if (current !== release) {
    git(checkout, 'fetch', 'origin', 'main');
    // Allow a previously updated checkout only if it is on official main.
    git(checkout, 'merge-base', '--is-ancestor', current, 'origin/main');
    git(checkout, 'merge-base', '--is-ancestor', release, 'origin/main');
    const common = git(checkout, 'merge-base', release, current);
    if (common === current) git(checkout, 'merge', '--ff-only', release);
    else if (common !== release) throw new Error('Unexpected checkout history.');
  }
}

function main() {
  const [action, ...extra] = process.argv.slice(2);
  if (!action || action === '--help') return console.log(usage);
  if (action !== 'install' || extra.length) throw new Error(usage);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (process.platform !== 'linux' || !process.getuid() || !existsSync('/proc/self/fd') ||
      major < 22 || (major === 22 && minor < 13)) throw new Error('Use non-root Linux with procfs and Node 22.13+.');
  const project = realpathSync('.');
  const cli = join(checkout, 'cli.mjs');
  if (existsSync(link) && realpathSync(link) !== cli) {
    throw new Error('Existing installation at ' + link + '. Use agy-core update or uninstall it before switching.');
  }
  for (const tool of ['git', 'npm', 'agy']) run(home, tool, ['--version'], true);
  prepare();
  run(checkout, process.execPath, [cli, 'install']);
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: project, env, encoding: 'utf8' });
  if (root.status === 0 && root.stdout.trim() && lstatSync(join(root.stdout.trim(), '.git')).isDirectory()) {
    run(checkout, process.execPath, [cli, 'connect', realpathSync(root.stdout.trim())]);
    run(checkout, process.execPath, [cli, 'doctor']);
    console.log('Verified. Restart Antigravity to load AGY-Core.');
  } else {
    console.log('No standalone repository here. To enable MCP, run ~/.local/bin/agy-core connect in a Git project.');
  }
}

try { main(); } catch (error) {
  console.error('AGY-Core:', error.message);
  process.exitCode = 1;
}
