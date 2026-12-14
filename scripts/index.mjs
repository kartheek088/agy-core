import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  budget, command, fingerprint, hasSensitiveContent, MAX_FILE, MAX_FILES, MAX_SOURCE,
  omitted, read, safePath, storageUnavailable, textSource,
} from './repository.mjs';
import { digest } from './state.mjs';

// Invalidate summaries created before package subpath imports were retained.
const version = 3;
const bloomSize = 512;
const js = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const python = /\.py$/i;
const parserPath = name => fileURLToPath(new URL('./parsers/' + name, import.meta.url));
const groups = ['definitions', 'references', 'imports', 'routes'];
const limits = [96, 192, 64, 32];

export const words = value => value.toLowerCase().match(/[a-z0-9_$]{2,80}/g) ?? [];
const positions = word => {
  const hash = createHash('sha256').update(word).digest();
  return [0, 2, 4].map(offset => hash.readUInt16LE(offset) % (bloomSize * 8));
};
function signature(text) {
  const bits = Buffer.alloc(bloomSize);
  const tokens = new Set(words(text));
  // Preserve whole identifiers and let prose queries reach configuration
  // keys and code identifiers written in a different naming convention.
  for (const word of words(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' '))) {
    tokens.add(word);
  }
  if (tokens.size > 1200) omitted.add('per-file keyword limit');
  let count = 0;
  for (const word of tokens) {
    if (count++ >= 1200) break;
    for (const bit of positions(word)) bits[bit >> 3] |= 1 << (bit % 8);
  }
  return { keywords: bits.toString('base64'), keywordTruncated: tokens.size > 1200 };
}
export function keywordCounter(terms) {
  const probes = terms.map(positions);
  if (!probes.length) return () => 0;
  return entry => {
    const bits = Buffer.from(entry.keywords, 'base64');
    let hits = 0;
    for (const probe of probes) if (probe.every(bit => bits[bit >> 3] & 1 << (bit % 8))) hits++;
    return hits;
  };
}

function validRow(row, group) {
  return Array.isArray(row) && (row.length === 5 || row.length === 6) &&
    typeof row[0] === 'string' && /^[a-z-]{2,20}$/i.test(row[0]) &&
    typeof row[1] === 'string' && row[1].length <= 160 &&
    (/^(?:node:)?[\w$./@-]+$/.test(row[1]) ||
      (group === 'imports' && /^#[\w$@-][\w$./@-]*$/.test(row[1]))) &&
    row.slice(2, 5).every(n => Number.isInteger(n) && n > 0 && n <= MAX_FILE + 1) &&
    row[2] <= row[3] &&
    (row.length === 5 || typeof row[5] === 'string' && /^[\w$]{1,160}$/.test(row[5]));
}

function validateEntry(entry) {
  return entry && typeof entry.fingerprint === 'string' && /^\d+(?::\d+){4}$/.test(entry.fingerprint) &&
    typeof entry.hash === 'string' && /^[a-f0-9]{64}$/.test(entry.hash) &&
    typeof entry.oid === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(entry.oid) &&
    typeof entry.changed === 'boolean' && typeof entry.keywords === 'string' &&
    entry.keywords.length === 684 && /^[A-Za-z0-9+/]+=$/.test(entry.keywords) &&
    ['ast', 'lexical', 'fallback'].includes(entry.analysis) &&
    groups.every((key, index) => Array.isArray(entry[key]) &&
      entry[key].length <= limits[index] && entry[key].every(row => validRow(row, key)));
}

function snapshot(state) {
  const saved = state?.get('cache');
  if (!saved) return null;
  if (saved.format !== version || !Array.isArray(saved.entries) || saved.entries.length > MAX_FILES ||
      saved.entries.some(row => !Array.isArray(row) || typeof row[0] !== 'string' ||
        !safePath(row[0]) || !validateEntry(row[1]))) {
    throw new Error('Cache format is invalid or incompatible.');
  }
  return saved;
}

function emptyStructure(entry, fallback) {
  entry.analysis = fallback ? 'fallback' : 'lexical';
  for (const key of groups) entry[key] = [];
}

function parseBatch(kind, files, scratch) {
  if (!files.length) return;
  const program = kind === 'js' ? process.execPath : 'python3';
  const args = kind === 'js' ? ['--max-old-space-size=96', parserPath('javascript.cjs')] :
    ['-I', '-S', '-B', parserPath('python.py')];
  for (let start = 0; start < files.length; start += 24) {
    const batch = files.slice(start, start + 24);
    const child = budget() ? command(program, args, {
      cwd: scratch, input: JSON.stringify(batch.map(([path, body]) => [path, body])), timeoutLimit: 1300,
    }) : null;
    let output = [];
    if (child?.status === 0 && !child.error) {
      try { output = JSON.parse(child.stdout.toString('utf8')); } catch { /* Fall back. */ }
    }
    for (const [index, [,, entry]] of batch.entries()) {
      const data = output[index];
      if (!data) {
        omitted.add('parser unavailable, bounded or unsupported syntax');
        entry.retry = !Object.hasOwn(output, index);
        continue;
      }
      entry.analysis = 'ast';
      if (data.truncated) {
        entry.truncated = true;
        omitted.add('per-file structural limit');
      }
      for (const key of groups) {
        const seen = new Set();
        entry[key] = data[key].filter(row => {
          if (!validRow(row, key) || hasSensitiveContent(row[1]) || hasSensitiveContent(row[5] ?? '')) {
            entry.truncated = true;
            omitted.add('structural values excluded by safety or format limits');
            return false;
          }
          const signature = JSON.stringify(row);
          if (seen.has(signature)) return false;
          seen.add(signature);
          return true;
        });
      }
    }
  }
}

export function inspectCache(state) {
  const saved = snapshot(state);
  return saved ? { format: saved.format, files: saved.entries.length, updatedAt: saved.updatedAt } :
    { format: version, files: 0, updatedAt: null };
}

export function buildIndex(repo, state, options) {
  function update(readOnly) {
    let saved;
    if (!options.rebuild) {
      try { saved = snapshot(state); }
      catch (error) {
        if (error.unsafeState) throw error;
        if (storageUnavailable(error)) {
          if (!options.allowTransient && !readOnly) throw error;
          omitted.add('cache read blocked (' + error.code + '); using transient index');
          readOnly = true;
        } else omitted.add('invalid cache rebuilt');
      }
    }
    const previous = new Map(saved?.entries ?? []);
    const session = options.session;
    if (session) for (const [path, entry] of session) previous.set(path, entry);
    const current = new Map();
    const oldPaths = new Map();
    const currentPaths = new Set(repo.paths.map(([path]) => path));
    const scoped = Boolean(repo.scope?.length);
    const info = { hits: 0, hashHits: 0, parsed: 0, removed: 0, renames: 0, readBytes: 0 };
    for (const [path, entry] of previous) {
      if (!currentPaths.has(path)) {
        if (oldPaths.has(entry.hash)) oldPaths.set(entry.hash, null);
        else oldPaths.set(entry.hash, entry);
        if (!scoped) info.removed++;
      }
    }
    const queues = { js: [], py: [] };
    const priorities = options.priorities ?? [];
    const paths = [...repo.paths].sort(([a], [b]) =>
      Number(priorities.some(term => b.toLowerCase().includes(term))) -
      Number(priorities.some(term => a.toLowerCase().includes(term))));
    const bodies = new Map();
    for (const [path, oid] of paths.slice(0, MAX_FILES)) {
      if (!budget()) {
        omitted.add('index time limit');
        break;
      }
      const stamp = fingerprint(repo.root, path, repo.device);
      const old = previous.get(path);
      if (old && stamp && stamp === old.fingerprint && old.oid === oid && !old.retry && !options.refresh) {
        current.set(path, old);
        info.hits++;
        continue;
      }
      if (!stamp) {
        omitted.add('unsafe, missing or oversized index paths');
        continue;
      }
      if (info.readBytes >= MAX_SOURCE) {
        omitted.add('index source byte limit');
        continue;
      }
      const content = read(repo.root, path, Math.min(MAX_FILE, MAX_SOURCE - info.readBytes), repo.device);
      if (!content || fingerprint(repo.root, path, repo.device) !== stamp) {
        omitted.add('source unreadable, oversized or changed during indexing');
        continue;
      }
      info.readBytes += content.length;
      const body = textSource(content);
      if (body === null) {
        omitted.add('non-text or sensitive content');
        continue;
      }
      bodies.set(path, body);
      const hash = digest(content);
      const changed = createHash(repo.algorithm).update('blob ' + content.length + '\0')
        .update(content).digest('hex') !== oid;
      const entry = { hash, fingerprint: stamp, oid, changed };
      const renamed = oldPaths.get(hash);
      const same = old?.hash === hash ? old : renamed;
      const language = js.test(path) ? 'js' : python.test(path) ? 'py' : null;
      // Parser selection depends on the full extension, including JSX mode.
      if (same && !same.retry && (same === old || !language)) {
        current.set(path, { ...same, ...entry });
        if (same !== old) info.renames++;
        info.hashHits++;
        continue;
      }
      if (renamed) info.renames++;
      Object.assign(entry, signature(body));
      emptyStructure(entry, Boolean(language));
      current.set(path, entry);
      if (language) queues[language].push([path, body, entry]);
    }
    if (paths.length > MAX_FILES) omitted.add('index file limit');
    parseBatch('js', queues.js, repo.scratch);
    parseBatch('py', queues.py, repo.scratch);
    info.parsed = [...queues.js, ...queues.py].filter(row => row[2].analysis === 'ast').length;
    if ([...current.values()].some(entry => entry.truncated)) omitted.add('index contains truncated structural data');
    if ([...current.values()].some(entry => entry.analysis === 'fallback')) omitted.add('index contains lexical fallback');
    if ([...current.values()].some(entry => entry.keywordTruncated)) omitted.add('per-file keyword limit');
    if (!readOnly &&
        (!saved || info.removed || info.hits !== current.size || (!scoped && saved.entries.length !== current.size))) {
      try {
        const entries = scoped ? [...current, ...[...previous].filter(([path]) => !current.has(path))].slice(0, MAX_FILES) : [...current];
        info.writtenBytes = state.put('cache', {
          format: version, updatedAt: new Date().toISOString(), entries,
        });
      } catch (error) {
        if (error.message === 'Project cache byte limit exceeded.') {
          omitted.add('cache byte limit; current index not persisted');
        } else if (options.allowTransient && storageUnavailable(error)) {
          omitted.add('cache snapshot persistence blocked (' + error.code + '); used in-memory index');
        } else throw error;
      }
    }
    // One map per MCP server. Only summaries survive requests. Revalidate the
    // inventory, file fingerprint and Git object ID before every reuse.
    if (session) {
      session.clear();
      let bytes = 0;
      for (const [path, entry] of current) {
        bytes += Buffer.byteLength(JSON.stringify([path, entry]));
        if (bytes > 4 * 1024 * 1024) break;
        session.set(path, entry);
      }
    }
    return { entries: current, info, bodies };
  }
  if (options.readOnly) return update(true);
  let started = false;
  try {
    return state.locked('cache', () => {
      started = true;
      return update(false);
    });
  } catch (error) {
    if (started || !options.allowTransient || !storageUnavailable(error)) throw error;
    omitted.add('cache lock creation blocked (' + error.code + '); using transient index');
    return update(true);
  }
}
