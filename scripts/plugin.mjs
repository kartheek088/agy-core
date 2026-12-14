import { spawnSync } from 'node:child_process';
import {
  accessSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalRoot, dirFlags, openBelow, read, withApprovedDirectory } from './repository.mjs';

const checkout = fileURLToPath(new URL('../', import.meta.url));
const files = ['plugin.json', 'hooks.json', 'rules', 'skills', 'scripts', 'agents'];
const name = 'agy-core';
const fdPath = fd => '/proc/self/fd/' + fd;
const operations = ['install', 'update', 'rollback', 'remove', 'health'];
const backupId = /^backup-[A-Za-z0-9]{6}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;

function localInfo(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function manifest(fd, device) {
  const bytes = read(fd, 'plugin.json', 8192, device);
  if (!bytes) throw new Error('Plugin manifest is missing, unsafe or too large.');
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('Invalid plugin manifest JSON.'); }
  if (value?.name !== name || !versionPattern.test(value.version ?? '')) throw new Error('Unknown plugin or version.');
  return value.version;
}

function ownedDirectory(parent, part, device, create = false) {
  if (create) {
    try { mkdirSync(join(fdPath(parent), part), 0o700); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const fd = openBelow(parent, [part], dirFlags, device);
  const info = fstatSync(fd);
  if (info.uid === process.getuid() && !(info.mode & 0o022)) return fd;
  closeSync(fd);
  throw new Error('Plugin directories must be owned by the current user and must not be group- or world-writable.');
}

function inspectBundle(root, device, destination) {
  const max = 3 * 1024 * 1024;
  let total = 0;
  let count = 0;
  function inspect(directory, entry, target) {
    const info = lstatSync(join(fdPath(directory), entry));
    if (++count > 400 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry) ||
        (!destination && (info.uid !== process.getuid() || info.mode & 0o022))) {
      throw new Error('Unsafe or oversized plugin bundle.');
    }
    if (info.isDirectory()) {
      const fd = openBelow(directory, [entry], dirFlags, device);
      try {
        if (target) mkdirSync(target, 0o700);
        for (const child of readdirSync(fdPath(fd))) inspect(fd, child, target ? join(target, child) : null);
      } finally { closeSync(fd); }
      return;
    }
    const bytes = info.isFile() && read(directory, entry, max - total, device);
    if (!bytes) throw new Error('Unsafe or oversized plugin bundle.');
    total += bytes.length;
    if (target) writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
  }
  if (destination) mkdirSync(destination, 0o700);
  for (const entry of destination ? files : readdirSync(fdPath(root))) {
    inspect(root, entry, destination ? join(destination, entry) : null);
  }
}

function invoke(program, args, cwd, env, stdio) {
  const result = spawnSync(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe', ...stdio],
    encoding: 'utf8', maxBuffer: 64 * 1024, timeout: 12000, killSignal: 'SIGKILL' });
  if (result.error || result.status !== 0) {
    throw new Error(program.split('/').at(-1) + ' failed (' + (result.error?.code ?? result.status ?? result.signal) + ').');
  }
  return result.stdout;
}

function validator(scratch, workspace) {
  const outsideWorkspace = value => value !== workspace && !value.startsWith(workspace + '/');
  const paths = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).flatMap(part => {
    if (!isAbsolute(part)) return [];
    try {
      const canonical = realpathSync(part);
      return outsideWorkspace(canonical) ? [canonical] : [];
    } catch { return []; }
  });
  let executable;
  for (const path of paths) {
    try {
      const resolved = realpathSync(join(path, 'agy'));
      if (!outsideWorkspace(resolved) || !statSync(resolved).isFile()) continue;
      accessSync(resolved, constants.X_OK);
      executable = resolved;
      break;
    } catch { /* Continue past unavailable executables. */ }
  }
  if (!executable) throw new Error('No trusted AGY executable available outside the target workspace.');
  const env = { PATH: paths.join(delimiter), HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_STATE_HOME: scratch, LANG: 'C' };
  const cliVersion = invoke(executable, ['--version'], scratch, env, []).trim();
  if (!versionPattern.test(cliVersion)) throw new Error('Could not identify the AGY CLI version.');
  return {
    cliVersion, executable,
    validate(parent, path) {
      invoke(executable, ['plugin', 'validate', '--strict', join('/proc/self/fd/3', path)], scratch, env, [parent]);
    },
  };
}

function manage(workspace, action, requestedBackup) {
  const fds = [];
  let temporary;
  let scratch;
  const open = (fd, part, create) => {
    const child = ownedDirectory(fd, part, workspace.device, create);
    fds.push(child);
    return child;
  };
  try {
    scratch = mkdtempSync(join(tmpdir(), 'agy-plugin-home-'));
    const validate = validator(scratch, workspace.path);
    const agentsPath = join(fdPath(workspace.root), '.agents');
    if (action === 'health' && !localInfo(agentsPath)) return { cli: validate.cliVersion, installed: null };
    const agents = open(workspace.root, '.agents', action === 'install');
    if (action === 'health' && !localInfo(join(fdPath(agents), 'plugins'))) {
      return { cli: validate.cliVersion, installed: null };
    }
    const plugins = open(agents, 'plugins', action === 'install');
    const installedPath = join(fdPath(plugins), name);
    if (action === 'health') {
      if (!localInfo(installedPath)) return { cli: validate.cliVersion, installed: null };
      const current = open(plugins, name);
      const installed = manifest(current, workspace.device);
      inspectBundle(current, workspace.device);
      validate.validate(plugins, name);
      return { cli: validate.cliVersion, installed, validation: 'strict passed' };
    }

    const lock = join(fdPath(agents), 'agy-core-install.lock');
    const lockFd = openSync(lock, 'wx', 0o600);
    try {
      const current = localInfo(installedPath) ? open(plugins, name) : null;
      if (action === 'install' ? current !== null : current === null && action !== 'rollback') {
        throw new Error(current === null ? 'No workspace bundle exists.' : 'An existing bundle requires update.');
      }
      const previous = current === null ? null : manifest(current, workspace.device);
      let candidate;
      let candidatePath;
      let candidateVersion;
      if (action === 'rollback') {
        const backups = open(agents, 'agy-core-backups');
        candidate = open(backups, requestedBackup);
        candidatePath = 'bundle';
        const bundle = open(candidate, candidatePath);
        candidateVersion = manifest(bundle, workspace.device);
        inspectBundle(bundle, workspace.device);
        validate.validate(candidate, candidatePath);
      } else if (action !== 'remove') {
        temporary = mkdtempSync(join(fdPath(agents), 'agy-core-stage-'));
        candidate = open(agents, temporary.split('/').at(-1));
        candidatePath = 'bundle';
        withApprovedDirectory(realpathSync(checkout), source =>
          inspectBundle(source.root, source.device, join(fdPath(candidate), candidatePath)));
        candidateVersion = manifest(open(candidate, candidatePath), workspace.device);
        validate.validate(candidate, candidatePath);
      }

      // Move only within pinned same-device directories. GNU mv's no-clobber
      // mode plus the source check also detects a concurrent foreign writer.
      function move(from, child, to, target) {
        invoke('/usr/bin/mv', ['-T', '-n', '--', join('/proc/self/fd/3', child), join('/proc/self/fd/4', target)],
          scratch, { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, [from, to]);
        if (localInfo(join(fdPath(from), child))) throw new Error('Destination changed during installation.');
      }

      let saved;
      let backup;
      if (current !== null) {
        const backups = open(agents, 'agy-core-backups', true);
        backup = mkdtempSync(join(fdPath(backups), 'backup-')).split('/').at(-1);
        saved = open(backups, backup);
        move(plugins, name, saved, 'bundle');
      }
      try {
        if (candidate !== undefined) move(candidate, candidatePath, plugins, name);
      } catch (error) {
        if (saved !== undefined && !localInfo(installedPath)) move(saved, 'bundle', plugins, name);
        throw error;
      }
      return { action, cli: validate.cliVersion, previous, backup: backup ?? null,
        installed: candidateVersion ?? null };
    } finally {
      closeSync(lockFd);
      unlinkSync(lock);
    }
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
    for (const fd of fds.reverse()) closeSync(fd);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function installForUser() {
  const stage = mkdtempSync(join(tmpdir(), 'agy-global-stage-'));
  try {
    const home = join(stage, 'validation-home');
    mkdirSync(home, 0o700);
    const sourcePath = realpathSync(checkout);
    const agy = validator(home, sourcePath);
    const staged = join(stage, 'bundle');
    const version = withApprovedDirectory(sourcePath, source => {
      inspectBundle(source.root, source.device, staged);
      return manifest(source.root, source.device);
    });
    const fd = openSync(stage, dirFlags);
    try { agy.validate(fd, 'bundle'); } finally { closeSync(fd); }
    // The native installer needs the caller's ordinary AGY profile.
    invoke(agy.executable, ['plugin', 'install', staged], stage, undefined, []);
    return { scope: 'current-user', installed: version, cli: agy.cliVersion };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('Use a non-root Linux workspace.');
  const [action, rootFlag, root, backupFlag, backup, ...extra] = process.argv.slice(2);
  let result;
  if (action === 'global-install' && rootFlag === undefined) result = installForUser();
  else if (action === 'version' && rootFlag === undefined) {
    result = withApprovedDirectory(canonicalRoot(realpathSync(checkout)), workspace =>
      ({ version: manifest(workspace.root, workspace.device) }));
  } else {
    if (!operations.includes(action) || rootFlag !== '--root' || !root || !isAbsolute(root) || extra.length ||
        (action === 'rollback' ? backupFlag !== '--backup' || !backupId.test(backup ?? '') : backupFlag !== undefined)) {
      throw new Error('Usage: plugin.mjs version | global-install | install|update|remove|health --root PATH | rollback --root PATH --backup ID');
    }
    const path = canonicalRoot(root);
    if (path !== root) throw new Error('Use the exact canonical workspace path.');
    result = withApprovedDirectory(path, workspace => manage(workspace, action, backup));
  }
  writeFileSync(1, JSON.stringify(result) + '\n');
} catch (error) {
  writeFileSync(2, 'Plugin operation blocked: ' + (error.code ?? error.message) + '\n');
  process.exitCode = 1;
}
