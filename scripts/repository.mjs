import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, mkdirSync, mkdtempSync, opendirSync, openSync,
  read as readFd, readSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { visualAsset } from './visual/assets.mjs';

const MAX_INDEX = 4 * 1024 * 1024;
const MAX_PATHS = 2500;
export const MAX_FILES = 300;
export const MAX_FILE = 96 * 1024;
export const MAX_SOURCE = 2 * 1024 * 1024;
export const MAX_OUTPUT = 12 * 1024;
let deadline = performance.now() + 5000;
let operationDeadline = deadline;
export const omitted = new Set();
export const storageUnavailable = error => ['EROFS', 'EACCES', 'EPERM', 'ENOSPC', 'EDQUOT'].includes(error?.code);
const extraQualityInput = /(?:^|\/)(?:\.gitignore|\.editorconfig|[^/]+\.lock|[^/]+\.ini|[^/]+\.cfg|requirements[^/]*\.txt|Dockerfile\.[^/]+|package-lock\.json|(?:tsconfig|jsconfig)[^/]*\.json)$/i;
const env = { PATH: (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).filter(isAbsolute).join(delimiter),
  LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1' };
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// Linux O_PATH opens an inode for inspection without opening its data stream.
const pathFlags = 0x200000 | constants.O_NOFOLLOW;
const sensitivePaths = [
  /^\.env(?:$|[._-]|rc$)/i,
  /^\.(?:git|hg|svn|ssh|aws|azure|gnupg|config|agents|codex|gemini|npmrc|netrc|pypirc|docker|kube|mcp\.json|claude\.json)$/i,
  /^\.(?:cache|checkpoints|local|mozilla|antigravity(?:-ide)?|claude|password-store)$/i,
  /^(?:google-chrome(?:-beta|-unstable)?|brave-browser|microsoft-edge(?:-beta|-dev)?|user data|mcp_config\.json|benchmark-results|transcripts?|session[-_]logs?)$/i,
  /^(?:node_modules|vendor|dist|coverage|browser[-_]profiles?)(?:$|[._-])/i,
  /(?:^|[._-])(?:secrets?|credentials?|private[_-]?keys?|api[_-]?keys?|auth[_-]?tokens?|service[_-]?accounts?)(?:$|[._-])/i,
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519))/i,
  /\.(?:pem|key|pfx|p12|jks|kdbx|keystore)$/i,
];
const source = /(?:\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|swift|cs|[ch](?:pp|xx)?|scala|sh|sql|html?|css|scss|vue|svelte|md|json|ya?ml|toml|xml|graphql|proto)|(?:^|\/)(?:Dockerfile|Makefile))$/i;
const sensitiveContent = [
  /-----BEGIN [^\r\n]{0,64}PRIVATE KEY-----/,
  /(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|glpat-[a-zA-Z0-9_-]{20,}|xox[baprs]-[a-zA-Z0-9-]{12,}/,
  /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:private[_-]?key|credential|client[_-]?secret)["']?[ \t]*[:=][ \t]*["'][^\r\n"'<>]{8,}["']/i,
  /\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic)[ \t]+[a-z0-9+/_=.~-]{8,}/i,
  /\b(?:api[_-]?key|(?:client[_-]?)?secret|password|(?:access[_-]?|refresh[_-]?)?token)["']?[ \t]*[:=][ \t]*["'][^\r\n"'<>]{8,}["']/i,
  /^[ \t]*(?:export[ \t]+)?(?:api[_-]?key|client[_-]?secret|password|(?:access[_-]?|refresh[_-]?)?token)[ \t]*[:=][ \t]*[a-z0-9+/_=.~-]{8,}(?=[ \t,;#}]|$)/im,
];

export function budget() {
  return Math.max(0, Math.ceil(Math.min(deadline, operationDeadline) - performance.now()));
}

export function freshInventoryBudget(run) {
  const previous = [deadline, operationDeadline];
  deadline = operationDeadline = performance.now() + 5000;
  const restore = () => { [deadline, operationDeadline] = previous; };
  let result;
  try { result = run(); } catch (error) { restore(); throw error; }
  if (result instanceof Promise) return result.finally(restore);
  restore();
  return result;
}

export function withinBudget(ms, run) {
  const old = operationDeadline;
  operationDeadline = Math.min(old, performance.now() + ms);
  try { return run(); } finally { operationDeadline = old; }
}

export function command(program, args, { cwd, input, timeoutLimit = Infinity } = {}) {
  const timeout = Math.min(budget(), timeoutLimit);
  if (!timeout) throw new Error('Time budget exhausted.');
  let stdin = 'ignore';
  try {
    if (input !== undefined) {
      const inputPath = join(cwd, '.git', 'agy-context-input');
      try {
        const writer = openSync(inputPath, 'wx', 0o600);
        try {
          // Remove the directory entry before copying source into the inode.
          unlinkSync(inputPath);
          writeFileSync(writer, input);
          stdin = openSync('/proc/self/fd/' + writer, constants.O_RDONLY);
        } finally {
          closeSync(writer);
        }
      } catch (error) {
        if (!storageUnavailable(error)) throw error;
        throw new Error('Temporary subprocess input blocked (' + error.code + '). Use native reads.');
      }
    }
    return spawnSync(program, args, { env: { ...env, HOME: cwd, XDG_CONFIG_HOME: cwd },
      cwd, timeout, killSignal: 'SIGKILL',
      maxBuffer: MAX_INDEX, stdio: [stdin, 'pipe', 'pipe'] });
  } finally {
    if (typeof stdin === 'number') closeSync(stdin);
  }
}

function git(args, cwd, input, accepted = [0]) {
  const result = command('git', args, { cwd, input });
  if (result.error || !accepted.includes(result.status)) {
    if (result.stderr?.includes('Read-only file system')) {
      throw Object.assign(new Error('Temporary Git operation blocked.'), { code: 'EROFS' });
    }
    throw new Error('Git metadata inspection failed (' + (result.error?.code ?? result.status) + ').');
  }
  return result.stdout;
}

// Each open is relative to a pinned directory descriptor. No path component
// may be a symlink, including ancestors of the approved root.
export function openBelow(start, parts, flags, device) {
  let parent = start;
  try {
    for (const [index, part] of parts.entries()) {
      const next = openSync('/proc/self/fd/' + parent + '/' + part,
        index === parts.length - 1 ? flags : dirFlags);
      if (parent !== start) closeSync(parent);
      parent = next;
      if (device !== undefined && fstatSync(parent).dev !== device) {
        throw new Error('Mount boundary.');
      }
    }
    const result = parent;
    parent = start;
    return result;
  } finally {
    if (parent !== start) closeSync(parent);
  }
}

function pinFile(root, path, max, device) {
  const inode = openBelow(root, path.split('/'), pathFlags, device);
  try {
    const stat = fstatSync(inode, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(max)) throw new Error('Unsafe or oversized file.');
    const fd = openSync('/proc/self/fd/' + inode, constants.O_RDONLY | constants.O_NONBLOCK);
    return { fd, stat };
  } finally {
    closeSync(inode);
  }
}

function unchangedBytes(fd, stat, bytes, length) {
  if (length !== Number(stat.size)) throw new Error('File size changed during inspection.');
  const after = fstatSync(fd, { bigint: true });
  if (after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs || after.nlink !== 1n) {
    throw new Error('File changed during inspection.');
  }
  return bytes.subarray(0, length);
}

export function read(root, path, max, device, requiredIfPresent = false) {
  let fd;
  try {
    const pinned = pinFile(root, path, max, device);
    const { stat } = pinned;
    fd = pinned.fd;
    const size = Number(stat.size);
    const bytes = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    return unchangedBytes(fd, stat, bytes, length);
  } catch (error) {
    if (requiredIfPresent && error.code !== 'ENOENT' &&
        (error.code !== 'ENOTDIR' || path === '.git/info/exclude')) {
      throw new Error('Ignore metadata cannot be safely read.');
    }
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function readParallel(repo, path, signal, ms) {
  const stop = performance.now() + Math.min(ms, budget());
  function check() {
    if (signal.aborted || performance.now() >= stop) throw new Error('Source read cancelled or timed out.');
  }
  check();
  const { fd, stat } = pinFile(repo.root, path, MAX_FILE, repo.device);
  try {
    const bytes = Buffer.allocUnsafe(Number(stat.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const at = length;
      const count = await new Promise((resolve, reject) =>
        readFd(fd, bytes, at, bytes.length - at, null, (error, count) => error ? reject(error) : resolve(count)));
      check();
      if (!count) break;
      length += count;
    }
    return unchangedBytes(fd, stat, bytes, length);
  } finally {
    closeSync(fd);
  }
}

export function safePath(path) {
  return path.length <= 320 && !/[\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && !sensitivePaths.some(pattern => pattern.test(part)));
}

function hasIgnoreRules(bytes) {
  // Git treats empty lines and lines beginning with an unescaped # as comments.
  return bytes.toString('latin1').split('\n').some(line => line !== '' && line[0] !== '#');
}

function discoverQuality(root, device, candidates) {
  const present = new Set();
  let visited = 0;
  const pending = [''];
  for (let i = 0; i < pending.length; i++) {
    if (!budget() || i >= 300 || visited >= MAX_PATHS) {
      omitted.add('workspace discovery limit');
      break;
    }
    const directory = pending[i];
    let fd;
    let entries;
    try {
      fd = directory ? openBelow(root, directory.split('/'), dirFlags, device) : root;
      entries = opendirSync('/proc/self/fd/' + fd);
      while (visited < MAX_PATHS && budget()) {
        const item = entries.readSync();
        if (!item) break;
        visited++;
        const path = directory ? directory + '/' + item.name : item.name;
        if (!safePath(path) || path.includes('\ufffd') || hasSensitiveContent(path)) continue;
        present.add(path);
        if (item.isDirectory()) pending.push(path);
        else if (!candidates.has(path)) candidates.set(path, null);
      }
      if (!budget() || visited >= MAX_PATHS) omitted.add('workspace discovery limit');
    } catch {
      omitted.add('workspace directory unavailable');
    } finally {
      entries?.closeSync();
      if (fd !== undefined && fd !== root) closeSync(fd);
    }
  }
  return present;
}

export function normalizeScope(scope) {
  if (!scope || (Array.isArray(scope) && !scope.length)) return null;
  const raw = Array.isArray(scope) ? scope : [scope];
  if (raw.length > 4) throw new Error('Specify at most four scope prefixes.');
  return [...new Set(raw.map(item => {
    if (typeof item !== 'string') throw new Error('Scope prefixes must be safe repository-relative paths.');
    const trimmed = item.replace(/\/+$/, '');
    if (!trimmed || !safePath(trimmed) || hasSensitiveContent(trimmed)) {
      throw new Error('Scope prefixes must be safe repository-relative paths.');
    }
    return trimmed;
  }))];
}

export function inventory(root, device, scratch, mode = false, scope = null) {
  const quality = mode === true;
  const visual = quality || mode === 'visual';
  const prefixes = normalizeScope(scope);
  const index = read(root, '.git/index', MAX_INDEX, device);
  if (!index) throw new Error('A readable, bounded index in a standalone .git directory is required.');
  const format = [['sha1', 20], ['sha256', 32]].find(([algorithm, length]) =>
    index.length >= 12 + length &&
    createHash(algorithm).update(index.subarray(0, -length)).digest().equals(index.subarray(-length)));
  if (!format) throw new Error('The Git index checksum is invalid or unavailable.');
  const [algorithm, hashBytes] = format;
  git(['init', '--quiet', '--template=', '--object-format=' + algorithm], scratch);
  writeFileSync(join(scratch, '.git/index'), index);
  const indexRecords = git(['ls-files', '--cached', '--stage', '-z'], scratch);
  const records = indexRecords.toString('utf8').split('\0').filter(Boolean);
  const scopedRecords = prefixes ? records.filter(record => {
    const tab = record.indexOf('\t');
    if (tab === -1) return false;
    const path = record.slice(tab + 1);
    return prefixes.some(prefix => path === prefix || path.startsWith(prefix + '/'));
  }) : records;
  if (prefixes) omitted.add('scoped inventory; paths outside scope excluded');
  if (scopedRecords.length > MAX_PATHS) omitted.add('tracked path limit');
  const candidates = new Map();
  const regular = new RegExp('^100(?:644|755) ([a-f0-9]{' + hashBytes * 2 + '}) 0\\t(.+)$', 's');
  for (const record of scopedRecords.slice(0, MAX_PATHS)) {
    const entry = regular.exec(record);
    if (!entry) {
      omitted.add('non-regular or unmerged index entries');
      continue;
    }
    if (entry[2].includes('\ufffd') || !safePath(entry[2]) ||
        hasSensitiveContent(entry[2]) ||
        (!quality && !source.test(entry[2]) && !(visual && visualAsset(entry[2])))) continue;
    candidates.set(entry[2], entry[1]);
  }
  const present = quality ? discoverQuality(root, device, candidates) : null;
  const excludes = read(root, '.git/info/exclude', MAX_FILE, device, true);
  let hasRules = Boolean(excludes && hasIgnoreRules(excludes));
  if (hasRules) {
    mkdirSync(join(scratch, '.git/info'));
    writeFileSync(join(scratch, '.git/info/exclude'), excludes);
  }

  // Git evaluates ignore precedence in an isolated worktree containing only
  // validated ignore files. Git never opens source paths in the approved tree.
  const directories = new Set(['.']);
  for (const path of candidates.keys()) {
    for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) {
      directories.add(dir);
    }
  }
  const ignored = new Set();
  let ignoreBytes = excludes?.length ?? 0;
  for (const dir of directories) {
    if (!budget() || ignoreBytes >= MAX_SOURCE) {
      throw new Error('Ignore metadata exceeded its time or byte budget.');
    }
    const path = join(dir, '.gitignore');
    const bytes = read(root, path, Math.min(MAX_FILE, MAX_SOURCE - ignoreBytes), device, true);
    if (!bytes) continue;
    ignoreBytes += bytes.length;
    if (!hasIgnoreRules(bytes)) continue;
    hasRules = true;
    mkdirSync(join(scratch, dir), { recursive: true });
    writeFileSync(join(scratch, path), bytes);
  }
  if (candidates.size && hasRules) {
    const paths = [...candidates.keys()].join('\0') + '\0';
    for (const path of git(['check-ignore', '--no-index', '-z', '--stdin'],
      scratch, paths, [0, 1]).toString('utf8').split('\0')) ignored.add(path);
  }
  const paths = [...candidates].filter(([path]) => !ignored.has(path));
  const visualPaths = paths.filter(([path, oid]) => oid && visualAsset(path));
  if (!quality) return { algorithm, scope: prefixes, paths: paths.filter(([path]) => source.test(path)), visualPaths };
  return { algorithm, visualPaths, paths: paths.filter(([path, oid]) => oid && source.test(path)),
    qualityPaths: paths.filter(([path]) => source.test(path) || extraQualityInput.test(path) || visualAsset(path)),
    qualityPresent: omitted.has('workspace discovery limit') || omitted.has('workspace directory unavailable') ? null : present,
    unknownInputs: paths.filter(([path]) => !source.test(path) && !extraQualityInput.test(path) && !visualAsset(path)).length,
    indexIdentity: createHash('sha256').update(indexRecords).digest('hex') };
}

export function textSource(content) {
  try {
    const body = decoder.decode(content);
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body) && !hasSensitiveContent(body)) return body;
  } catch { /* Invalid UTF-8. */ }
  return null;
}

export function hasSensitiveContent(text) {
  return sensitiveContent.some(pattern => pattern.test(text));
}

export function fingerprint(root, path, device) {
  let fd;
  try {
    fd = openBelow(root, path.split('/'), pathFlags, device);
    const stat = fstatSync(fd, { bigint: true });
    if (stat.isFile() && stat.nlink === 1n && stat.size <= MAX_FILE) {
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    }
  } catch { /* An invalid path cannot reuse a cached entry. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

export function canonicalRoot(value) {
  const path = resolve(value);
  if (path === '/' || realpathSync(path) !== path) throw new Error('Use a canonical repository root.');
  return path;
}

function directoryIdentity(fd) {
  const stat = fstatSync(fd, { bigint: true });
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function checkIdentity(root, approvedIdentity) {
  const actual = directoryIdentity(root);
  if (approvedIdentity !== undefined && actual !== approvedIdentity) {
    throw new Error('Approved project directory changed. Verify the project path and restart the server.');
  }
  return actual;
}

export function withRepository(path, run, mode = false, approvedIdentity, scope = null) {
  const slash = openSync('/', dirFlags);
  let root;
  let scratch;
  let deferred = false;
  function cleanup() {
    if (root !== undefined) closeSync(root);
    closeSync(slash);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  try {
    root = openBelow(slash, path.slice(1).split('/'), dirFlags);
    const rootIdentity = checkIdentity(root, approvedIdentity);
    const device = fstatSync(root).dev;
    const configuredTemp = tmpdir();
    if (!isAbsolute(configuredTemp)) throw new Error('TMPDIR must be an approved absolute temporary directory.');
    let temp;
    try { temp = realpathSync(configuredTemp); }
    catch (error) {
      throw new Error('Temporary location unavailable (' + (error.code ?? 'unknown error') +
        '). Use native reads or an approved writable TMPDIR.');
    }
    if (temp === path || temp.startsWith(path + '/')) throw new Error('TMPDIR must be outside the inspected root.');
    let indexed;
    try {
      scratch = mkdtempSync(join(temp, 'agy-context-'));
      indexed = inventory(root, device, scratch, mode, scope);
    } catch (error) {
      if (!storageUnavailable(error)) throw error;
      throw new Error('Temporary ' + (scratch ? 'Git inventory write' : 'workspace creation (mkdtemp)') +
        ' blocked (' + error.code + '). Use native reads or an approved writable TMPDIR.');
    }
    const gitDir = openBelow(root, ['.git'], dirFlags, device);
    try {
      const identity = rootIdentity + '/' + directoryIdentity(gitDir);
      const result = run({ path, root, device, scratch, identity, ...indexed });
      if (result instanceof Promise) {
        deferred = true;
        return result.finally(cleanup);
      }
      return result;
    } finally {
      closeSync(gitDir);
    }
  } finally {
    if (!deferred) cleanup();
  }
}

// A non-Git workspace has its own identity and a pinned root. Callers may
// inspect only explicitly named artifacts and must validate every input path.
export function withApprovedDirectory(path, run, approvedIdentity) {
  const slash = openSync('/', dirFlags);
  let root;
  try {
    root = openBelow(slash, path.slice(1).split('/'), dirFlags);
    const identity = checkIdentity(root, approvedIdentity);
    return run({ path, root, device: fstatSync(root).dev, identity });
  } finally {
    if (root !== undefined) closeSync(root);
    closeSync(slash);
  }
}
