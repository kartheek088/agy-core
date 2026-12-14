import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import {
  budget, canonicalRoot, fingerprint, MAX_FILE, MAX_FILES, MAX_SOURCE, normalizeScope, omitted, read, readParallel,
  safePath, textSource, withinBudget, withRepository,
} from './repository.mjs';
import { context, fileLookup, parseArgs, repoMap } from './intelligence.mjs';
import { graph, loadAliases } from './graph.mjs';
import { buildIndex, words } from './index.mjs';
import { freshRecords } from './memory.mjs';
import { withState } from './state.mjs';
import { visualContext } from './visual/context.mjs';

const fields = {
  overview: [],
  visual: ['file', 'limit'],
  map: ['focus', 'limit'],
  lookup: ['query', 'file', 'depth', 'limit', 'expand'],
  trace: ['symbol', 'depth', 'limit', 'expand'],
  impact: ['symbol', 'file', 'depth', 'limit', 'expand'],
  tests: ['file', 'symbol', 'depth', 'limit', 'expand'],
  read: ['file', 'start', 'end'],
  changes: ['file', 'limit'],
  memory: ['query', 'limit'],
};

function bounded(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Expected an integer between ' + min + ' and ' + max + '.');
  }
  return value;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function argumentsFor(args) {
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!['--root', '--request'].includes(flag) || flags.has(flag) || !args[i + 1]) {
      throw new Error('Usage: context.mjs batch --root <repository> --request <JSON>');
    }
    flags.set(flag, args[i + 1]);
  }
  if (flags.size !== 2 || Buffer.byteLength(flags.get('--request')) > 8192) {
    throw new Error('Batch requires --root and a JSON --request of at most 8192 bytes.');
  }
  let request;
  try { request = JSON.parse(flags.get('--request')); }
  catch { throw new Error('Batch request must be valid JSON.'); }
  if (!object(request) || Object.keys(request).some(key =>
    !['operations', 'scope', 'concurrency', 'bytes', 'timeoutMs'].includes(key)) ||
    !Array.isArray(request.operations) || request.operations.length < 1 || request.operations.length > 8) {
    throw new Error('Batch requires between one and eight operations.');
  }
  return { root: canonicalRoot(flags.get('--root')), scope: normalizeScope(request.scope), operations: request.operations,
    concurrency: bounded(request.concurrency, 2, 1, 4), bytes: bounded(request.bytes, 12000, 3000, 32000),
    timeout: bounded(request.timeoutMs, 1000, 100, 2000) };
}

function validate(input, path) {
  if (!object(input) || typeof input.op !== 'string' || !Object.hasOwn(fields, input.op)) {
    throw new Error('Unknown read-only operation.');
  }
  const { op, ...values } = input;
  for (const [key, value] of Object.entries(values)) {
    if (!fields[op].includes(key)) throw new Error('Unsupported operation field.');
    if (value === undefined) continue;
    if (['file', 'symbol', 'query'].includes(key) &&
        (typeof value !== 'string' || !value.trim() || value.length > 320 || /[\x00-\x1f\x7f]/.test(value))) {
      throw new Error('Invalid text argument.');
    }
    if (key === 'expand' && typeof value !== 'boolean') throw new Error('Expand must be boolean.');
    if (key === 'focus' && (!Array.isArray(value) || value.length < 1 || value.length > 8 ||
        value.some(item => typeof item !== 'string' || !safePath(item)))) {
      throw new Error('Focus requires 1–8 safe repository-relative paths.');
    }
    if (['depth', 'limit', 'start', 'end'].includes(key) && !Number.isSafeInteger(value)) {
      throw new Error('Expected an integer argument.');
    }
  }
  if ((op === 'read' || values.file !== undefined) && (!values.file || !safePath(values.file))) {
    throw new Error('Expected a safe tracked repository-relative file.');
  }
  if (op === 'read') {
    const start = bounded(values.start, 1, 1, MAX_FILE);
    return { op, file: values.file, start, end: bounded(values.end, start + 11, start, MAX_FILE + 11) };
  }
  if (op === 'changes' || op === 'memory') {
    if (op === 'memory' && !values.query) throw new Error('Memory requires a query.');
    return { op, ...values, limit: bounded(values.limit, 8, 1, 20) };
  }
  if (op === 'overview') return { op };
  if (op === 'visual') return { op, ...values, limit: bounded(values.limit, 8, 1, 12) };
  if (op === 'map') {
    const args = ['map', ...(values.focus ? ['--focus', values.focus.join(',')] : []),
      ...(values.limit !== undefined ? ['--limit', String(values.limit)] : [])];
    return { op, options: parseArgs(args, path), limit: bounded(values.limit, 24, 1, 32) };
  }
  if (op === 'tests' && Boolean(values.file) === Boolean(values.symbol)) {
    throw new Error('Tests requires exactly one file or symbol.');
  }
  const command = op === 'tests' ? values.file ? 'impact' : 'trace' : op;
  const args = [command];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || key === 'limit' && op === 'tests') continue;
    if (key === 'expand') {
      if (value) args.push('--expand');
    } else args.push('--' + key, String(value));
  }
  if (op === 'lookup' && !values.file && !values.expand && values.depth === undefined &&
      /^[\w$]+$/.test(values.query)) args.push('--depth', '0');
  if (op === 'tests') args.push('--limit', '32');
  return { op, options: parseArgs(args, path), limit: bounded(values.limit, 12, 1, 32) };
}

const source = {
  overview: 'safe tracked Git index paths',
  visual: 'tracked manifest, stylesheet excerpts and path conventions',
  map: 'tracked worktree source, AST definitions and static import centrality',
  lookup: 'tracked worktree source',
  trace: 'tracked worktree source and static import edges',
  impact: 'tracked worktree source and static import edges',
  tests: 'tracked worktree source and static import edges',
  read: 'tracked worktree source',
  changes: 'tracked worktree compared to the Git index',
  memory: 'explicit local project notes and referenced worktree hashes',
};

function failed(op, message) {
  return { operation: op, provenance: Object.hasOwn(source, op) ? source[op] : 'batch request',
    status: 'failed', error: message };
}

function complete(op, data, notes) {
  return { operation: op, provenance: source[op], status: notes.length ? 'partial' : 'complete',
    incomplete: notes, data };
}

function overview(repo) {
  const directories = new Map();
  for (const [path] of repo.paths) {
    const directory = path.includes('/') ? path.split('/')[0] : '.';
    directories.set(directory, (directories.get(directory) ?? 0) + 1);
  }
  if (directories.size > 12) omitted.add('overview directory limit');
  return { trackedSourcePaths: repo.paths.length,
    directories: [...directories].sort((a, b) => b[1] - a[1]).slice(0, 12) };
}

function changes(repo, task, indexed) {
  const files = task.file ? repo.paths.filter(([path]) => path === task.file) : repo.paths;
  if (!files.length && task.file) throw new Error('File is unavailable in the safe tracked inventory.');
  const results = [];
  let examined = 0;
  let unavailable = 0;
  let readBytes = 0;
  for (const [path, oid] of files.slice(0, MAX_FILES)) {
    if (!budget() || readBytes >= MAX_SOURCE) break;
    examined++;
    const entry = indexed?.entries.get(path);
    let changed = entry && fingerprint(repo.root, path, repo.device) === entry.fingerprint ? entry.changed : undefined;
    if (changed === undefined) {
      const content = read(repo.root, path, Math.min(MAX_FILE, MAX_SOURCE - readBytes), repo.device);
      if (!content || textSource(content) === null) {
        unavailable++;
        continue;
      }
      readBytes += content.length;
      changed = createHash(repo.algorithm).update('blob ' + content.length + '\0')
        .update(content).digest('hex') !== oid;
    }
    if (changed) {
      if (results.length < task.limit) results.push({ path, worktreeDiffersFromIndex: true });
      else omitted.add('changed path limit');
    }
  }
  if (examined < files.length || unavailable) omitted.add('some tracked paths were unavailable or not checked');
  return { compared: 'worktree-to-index', examined, unavailable, results,
    scope: 'staged-only changes, untracked paths and raw patches excluded' };
}

function memory(repo, state, task) {
  const terms = [...new Set(words(task.query))].slice(0, 10);
  if (!terms.length) throw new Error('Memory query requires keywords.');
  const { rows, total } = freshRecords(repo, state, record => {
    const text = record.text.toLowerCase();
    return terms.some(term => text.includes(term));
  }, task.limit);
  if (total > rows.length) omitted.add('memory result limit');
  return { records: rows };
}

async function targetRead(repo, task, signal, timeout, notes) {
  if (!repo.paths.some(([path]) => path === task.file)) {
    throw new Error('File is unavailable in the safe tracked inventory.');
  }
  let bytes;
  try { bytes = await readParallel(repo, task.file, signal, timeout); }
  catch (error) {
    if (error.message === 'Source read cancelled or timed out.') throw error;
    throw new Error('Source unavailable, unsafe, oversized or modified while reading.');
  }
  const content = textSource(bytes);
  if (content === null) throw new Error('Source unavailable or excluded by the content filter.');
  const lines = content.split(/\r?\n/);
  if (task.start > lines.length) throw new Error('Requested line is outside the current file.');
  // Prefer intact lines to cropping every line of dense JSX. Keep a bounded
  // continuation for long files, and distinguish EOF from lost evidence.
  const last = Math.min(task.end, lines.length);
  const selected = [];
  let remaining = 4200;
  for (let i = task.start - 1; i < last && selected.length < 64; i++) {
    const line = lines[i];
    if (line.length > remaining && selected.length) break;
    if (line.length > remaining) notes.push('snippet limit');
    selected.push(line.slice(0, remaining));
    remaining -= line.length + 1;
    if (remaining <= 0) break;
  }
  const end = task.start + selected.length - 1;
  if (end < last) notes.push('source window limit');
  return { path: task.file, ...(end < last ? { nextLine: end + 1 } : {}),
    excerpts: [{ start: task.start, end, text: selected.join('\n') }] };
}

function render(root, results, limit, preparation) {
  const pack = () => {
    const edges = new Map();
    const excerpts = new Map();
    function identify(map, row) {
      const key = JSON.stringify(row);
      if (!map.has(key)) map.set(key, map.size);
      return map.get(key);
    }
    function compact(row) {
      const { excerpts: spans, connection, dependencies, ...rest } = row;
      return { ...rest,
        ...(spans ? { excerptIds: spans.map(span => identify(excerpts, { path: row.path, ...span })) } : {}),
        ...(connection ? { connectionId: identify(edges, connection) } : {}),
        ...(dependencies?.length ? { dependencyIds: dependencies.map(edge => identify(edges, edge)) } : {}),
      };
    }
    const operations = results.map(result => {
      if (!result.data) return result;
      let data = compact(result.data);
      if (data.results) data = { ...data, results: data.results.map(compact) };
      return { ...result, data };
    });
    return JSON.stringify({ root, preparation, operations,
      excerpts: [...excerpts.keys()].map(key => JSON.parse(key)),
      edges: [...edges.keys()].map(key => JSON.parse(key)) }) + '\n';
  };
  let output = pack();
  while (Buffer.byteLength(output) > limit) {
    const candidate = results.filter(result => result.data).sort((a, b) =>
      Buffer.byteLength(JSON.stringify(b.data)) - Buffer.byteLength(JSON.stringify(a.data)))[0];
    if (!candidate) throw new Error('Batch status records exceed the output budget.');
    const rows = candidate.data.results ?? candidate.data.records;
    if (rows?.length > 1) {
      const removed = rows.pop();
      if (removed.candidateOffset !== undefined) candidate.data.nextOffset = removed.candidateOffset;
    } else delete candidate.data;
    candidate.status = 'partial';
    if (!candidate.incomplete.includes('batch output byte limit')) candidate.incomplete.push('batch output byte limit');
    output = pack();
  }
  return output;
}

export async function batch(args) {
  if (process.platform !== 'linux') throw new Error('Linux with procfs is required.');
  const request = argumentsFor(args);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const output = await executeBatch(request, controller.signal);
    writeFileSync(1, output);
    if (controller.signal.aborted) process.exitCode = 130;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

export async function executeBatch(request, signal, identity, session) {
  const scope = normalizeScope(request.scope);
  return withRepository(request.root, async repo => {
    const baseNotes = [...omitted];
    const results = [];
    const tasks = request.operations.map((input, i) => {
      try { return validate(input, repo.path); }
      catch (error) {
        const known = typeof input?.op === 'string' && Object.hasOwn(fields, input.op);
        results[i] = failed(known ? input.op : 'unknown', error.message);
        return null;
      }
    });
    const structural = tasks.filter(task => task?.options && !(
      task.options.operation === 'lookup' && task.options.flags.file));
    let indexed;
    let edges;
    let indexError;
    let stateError;
    let indexNotes = [];
    const memo = new Map();
    function runMetadata(state) {
      if (structural.length) {
        omitted.clear();
        try {
          indexed = withinBudget(Math.min(3200, budget()), () => buildIndex(repo, state, {
            readOnly: true, session, priorities: [...new Set(structural.flatMap(({ options: { flags } }) =>
              words(flags.symbol ?? flags.query ?? flags.file ?? '')))].slice(0, 24),
          }));
          edges = graph(indexed.entries, loadAliases(repo, indexed.entries));
          indexed.reuseExcerpts = true;
        } catch (error) { indexError = error; }
        indexNotes = [...omitted];
        if (stateError) indexNotes.push('private cache unavailable; used transient indexing');
      }
      for (const [i, task] of tasks.entries()) {
        if (!task || task.op === 'read') continue;
        omitted.clear();
        try {
          if (signal.aborted || !budget()) throw new Error('Batch cancelled or time budget exhausted.');
          if ((structural.includes(task) && indexError) || (task.op === 'memory' && stateError)) {
            throw indexError ?? stateError;
          }
          const started = performance.now();
          const data = withinBudget(request.timeout, () => {
            if (task.op === 'overview') return overview(repo);
            if (task.op === 'visual') {
              const result = visualContext(repo, task);
              result.limits.forEach(note => omitted.add(note));
              return result;
            }
            if (task.op === 'changes') return changes(repo, task, indexed);
            if (task.op === 'memory') return memory(repo, state, task);
            if (task.options.operation === 'lookup' && task.options.flags.file) return fileLookup(repo, task.options);
            const { limit, flags, ...query } = task.options;
            const { limit: ignoredLimit, ...keyFlags } = flags;
            const key = JSON.stringify({ ...query, flags: keyFlags });
            const saved = memo.get(key);
            if (!saved || saved.data.limit < limit && saved.data.nextOffset !== null) {
              const result = task.op === 'map' ? repoMap(repo, task.options, indexed, edges) :
                context(repo, null, task.options, indexed, edges);
              memo.set(key, { notes: [...omitted], data: result });
            }
            const match = memo.get(key);
            for (const note of match.notes) omitted.add(note);
            const { cache, requirements, ...result } = match.data;
            if (task.op !== 'tests') {
              const next = result.results[limit]?.candidateOffset;
              if (next !== undefined) omitted.add('result page limit');
              return { ...result, limit, nextOffset: next ?? result.nextOffset,
                results: result.results.slice(0, limit) };
            }
            const related = result.results.filter(row => row.test);
            if (related.length > task.limit) omitted.add('related test result limit');
            return { ...result, results: related.slice(0, task.limit) };
          });
          if (performance.now() - started >= request.timeout) omitted.add('operation deadline reached');
          results[i] = complete(task.op, data, [...new Set([
            ...baseNotes, ...(structural.includes(task) ? indexNotes : []), ...omitted,
          ])]);
        } catch (error) { results[i] = failed(task.op, error.code ?? error.message); }
      }
    }
    if (structural.length || tasks.some(task => task?.op === 'memory')) {
      let ran = false;
      try {
        withState(repo.path, repo.identity, state => {
          ran = true;
          runMetadata(state);
        }, true);
      } catch (error) {
        if (ran) throw error;
        stateError = error;
        runMetadata(null);
      }
    } else runMetadata(null);
    const reads = tasks.map((task, i) => [task, i]).filter(([task]) => task?.op === 'read');
    const pendingReads = new Map();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(request.concurrency, reads.length) }, async () => {
      while (next < reads.length) {
        const [task, i] = reads[next++];
        try {
          const key = JSON.stringify([task.file, task.start, task.end]);
          if (!pendingReads.has(key)) {
            const notes = [...baseNotes];
            const pending = targetRead(repo, task, signal, request.timeout, notes);
            pendingReads.set(key, pending.then(data => ({ data, notes })));
          }
          const { data, notes } = await pendingReads.get(key);
          results[i] = complete(task.op, data, [...notes]);
        } catch (error) { results[i] = failed(task.op, error.code ?? error.message); }
      }
    }));
    return render(repo.path, results, request.bytes, indexed && {
      indexedFiles: indexed.entries.size, cacheHits: indexed.info.hits, parsed: indexed.info.parsed,
      readBytes: indexed.info.readBytes,
    });
  }, request.operations.some(item => item?.op === 'visual') ? 'visual' : false, identity, scope);
}
