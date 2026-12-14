import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { budget, canonicalRoot, fingerprint, MAX_FILE, normalizeScope, omitted, read, safePath, storageUnavailable, textSource, withRepository } from './repository.mjs';
import { buildIndex, inspectCache, keywordCounter, words } from './index.mjs';
import { graph, loadAliases, location, lookupPaths, rankFiles, traverse } from './graph.mjs';
import { memoryCommand, freshRecords } from './memory.mjs';
import { digest, withState } from './state.mjs';

const operations = {
  lookup: ['query', 'file', 'scope', 'expand', 'memory', 'depth', 'limit', 'offset', 'bytes', 'refresh', 'read-only'],
  trace: ['symbol', 'scope', 'expand', 'depth', 'limit', 'offset', 'bytes', 'refresh', 'read-only'],
  impact: ['file', 'symbol', 'scope', 'expand', 'depth', 'limit', 'offset', 'bytes', 'refresh', 'read-only'],
  map: ['scope', 'focus', 'limit', 'offset', 'bytes', 'refresh', 'read-only'],
  index: ['scope', 'refresh'],
  cache: ['confirm'],
  memory: ['id', 'confirm', 'limit', 'offset', 'bytes'],
};
const booleans = ['confirm', 'memory', 'refresh', 'expand', 'read-only'];

export function parseArgs(args, approvedPath) {
  const [operation] = args;
  if (!Object.hasOwn(operations, operation)) throw new Error(usage);
  let cursor = 1;
  const action = ['cache', 'memory'].includes(operation) ? args[cursor++] : null;
  const flags = Object.create(null);
  for (; cursor < args.length; cursor++) {
    const token = args[cursor];
    const name = token.slice(2);
    if (!token.startsWith('--') || !['root', ...operations[operation]].includes(name) || Object.hasOwn(flags, name)) {
      throw new Error('Invalid or repeated option for ' + operation + '. Allowed: --' +
        ['root', ...operations[operation]].join(', --') + '.');
    }
    flags[name] = booleans.includes(name) ? true : args[++cursor];
    if (!flags[name] || typeof flags[name] === 'string' && flags[name].startsWith('--')) {
      throw new Error('Missing value for --' + name + '.');
    }
  }
  if (!flags.root && !approvedPath) throw new Error('An explicit --root is required.');
  if (operation === 'lookup' && !words((flags.query ?? '').slice(0, 240)).length) {
    throw new Error('Lookup requires a keyword query.');
  }
  if (flags.symbol && !/^[\w$]{1,160}$/.test(flags.symbol)) throw new Error('Symbol must be a single identifier.');
  if (flags.file && !safePath(flags.file)) throw new Error('Impact requires a safe repository-relative file.');
  if (operation === 'lookup' && flags.file && (flags.memory || flags.expand || flags.refresh || flags.depth)) {
    throw new Error('File-scoped lookup does not use memory, graph expansion or indexing.');
  }
  if ((operation === 'trace' && !flags.symbol) ||
      (operation === 'impact' && Boolean(flags.file) === Boolean(flags.symbol))) {
    throw new Error('Trace requires --symbol. Impact requires exactly one of --file or --symbol.');
  }
  function number(name, fallback, min, max) {
    if (flags[name] === undefined) return fallback;
    const value = Number(flags[name]);
    if (!/^\d+$/.test(flags[name]) || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error('Option --' + name + ' must be between ' + min + ' and ' + max + '.');
    }
    return value;
  }
  const scope = flags.scope ? normalizeScope(flags.scope.split(',')) : null;
  const focus = flags.focus ? flags.focus.split(',') : [];
  if (focus.length > 8 || focus.some(item => !item || !safePath(item))) {
    throw new Error('Focus requires 1–8 safe repository-relative paths.');
  }
  return { operation, action, flags, scope, focus, path: approvedPath ?? canonicalRoot(flags.root),
    depth: number('depth', flags.expand && operation !== 'lookup' ? 5 : operation === 'lookup' ? 2 : 4, 0, 5),
    limit: number('limit', operation === 'map' ? 24 : 12, 1, 32),
    offset: number('offset', 0, 0, operation === 'lookup' && flags.file ? MAX_FILE : 300),
    bytes: number('bytes', 12000, 2000, 32000) };
}

export const usage = [
  'Usage: context.mjs <command> --root <repository> [options]',
  '  trace --symbol NAME          Trace dependencies, consumers and related tests',
  '  impact --file PATH           Trace affected consumers and tests (--symbol NAME also accepted)',
  '  lookup --query WORDS         Search paths, symbols and source (--file PATH scopes to one file)',
  '  map [--focus PATHS]          Rank key modules, exports and routes within a budget',
  '  batch --request JSON         Combine read-only context operations',
  '  index | cache ACTION | memory ACTION',
  '  Graph options: --depth 0..5, --expand, --limit, --offset, --bytes.',
  '  Use --read-only on lookup, trace or impact to avoid persistent writes.',
].join('\n');

const testPath = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)|[._-](?:test|spec)\.|(?:^|\/)test_/i;
const matchesTest = path => testPath.test(path);
const keywordPattern = terms => new RegExp(terms.map(term => term.replaceAll('$', '\\$')).join('|'), 'i');

function excerpts(lines, matcher, numbers, limit) {
  const ranges = [];
  for (const line of [...numbers].sort((a, b) => a - b)) {
    const text = lines[line - 1] ?? '';
    const offset = Math.max(0, text.search(matcher) - 50);
    if (text.length > 180) omitted.add('snippet limit');
    const snippet = text.slice(offset, offset + 180);
    const previous = ranges.at(-1);
    if (previous?.end + 1 === line && previous.text.length + snippet.length < 220) {
      previous.end = line;
      previous.text += '\n' + snippet;
    } else if (ranges.length < limit) ranges.push({ start: line, end: line, text: snippet });
    else omitted.add('per-result evidence limit');
  }
  return ranges;
}

export function fileLookup(repo, { flags, offset, limit }) {
  const [path, oid] = repo.paths.find(([path]) => path === flags.file) ?? [];
  const content = path && read(repo.root, path, MAX_FILE, repo.device);
  const body = content && textSource(content);
  if (typeof body !== 'string') throw new Error('File is unavailable in the safe tracked inventory.');
  const terms = [...new Set(words(flags.query.slice(0, 240)))];
  if (flags.query.length > 240 || terms.length > 10) omitted.add('query limit');
  const matcher = keywordPattern(terms.slice(0, 10));
  const lines = body.split(/\r?\n/);
  const hits = lines.flatMap((line, index) => matcher.test(line) ? [index + 1] : []);
  const nextOffset = offset + limit < hits.length ? offset + limit : null;
  if (nextOffset !== null) omitted.add('result page limit');
  return { operation: 'lookup', selection: 'file', indexedFiles: 0, offset, limit, nextOffset,
    results: [{ path, analysis: 'lexical', test: matchesTest(path),
      worktreeDiffersFromIndex: createHash(repo.algorithm).update('blob ' + content.length + '\0')
        .update(content).digest('hex') !== oid,
      excerpts: excerpts(lines, matcher, hits.slice(offset, offset + limit), limit) }] };
}

export function excerpt(repo, path, entry, indexed) {
  const { bodies } = indexed;
  let body = bodies.get(path);
  if (body === undefined) {
    const content = read(repo.root, path, MAX_FILE, repo.device);
    if (!content || digest(content) !== entry.hash) {
      omitted.add('source changed or unreadable during retrieval');
      return null;
    }
    body = textSource(content);
    if (body !== null && indexed.reuseExcerpts &&
        (indexed.excerptBytes ?? 0) + content.length <= 2 * 1024 * 1024) {
      bodies.set(path, body);
      indexed.excerptBytes = (indexed.excerptBytes ?? 0) + content.length;
    }
  } else if (fingerprint(repo.root, path, repo.device) !== entry.fingerprint) {
    omitted.add('source changed or unreadable during retrieval');
    return null;
  }
  return typeof body === 'string' ? body.split(/\r?\n/) : null;
}

export function context(repo, state, options, indexed, edges = graph(indexed.entries, loadAliases(repo, indexed.entries))) {
  const { operation, flags, depth, offset, limit } = options;
  const { entries, info } = indexed;
  const symbol = flags.symbol;
  const file = flags.file;
  if (file && !entries.has(file)) throw new Error('Impact file is not in the safe index.');
  const raw = flags.query ?? symbol ?? file ?? '';
  const terms = symbol ? [symbol.toLowerCase()] : [...new Set(words(raw.slice(0, 240)))].slice(0, 10);
  if (raw.length > 240 || new Set(words(raw.slice(0, 240))).size > 10) omitted.add('query limit');
  if (!terms.length) throw new Error('Lookup requires a keyword query.');
  const matcher = keywordPattern(terms);
  let requirements = [];
  if (flags.memory) {
    try {
      requirements = freshRecords(repo, state, row =>
        row.kind === 'requirement' && row.trust === 'user-confirmed' && matcher.test(row.text), 8)
        .rows.filter(record => !record.stale);
    } catch (error) {
      if (!storageUnavailable(error)) throw error;
      omitted.add('requested memory read blocked (' + error.code + ')');
    }
  }
  const memoryWords = [...new Set(requirements.flatMap(record => words(record.text)))].slice(0, 16);
  const lexicalHits = keywordCounter(terms);
  const memoryHits = keywordCounter(memoryWords);
  const ranked = [...entries].map(([path, entry]) => {
    const pathScore = terms.filter(term => path.toLowerCase().includes(term)).length * 6;
    const definitionHits = path === file ? entry.definitions : entry.definitions.filter(row =>
      symbol ? row[1] === symbol : terms.includes(row[1].toLowerCase()));
    const referenceHits = entry.references.filter(row =>
      symbol ? row[1] === symbol : terms.includes(row[1].toLowerCase()));
    const routeHits = path === file ? entry.routes : entry.routes.filter(row => matcher.test(row[1]));
    const keywordScore = lexicalHits(entry) * 4;
    const score = pathScore + Math.min(2, definitionHits.length) * 12 +
      Math.min(3, referenceHits.length) * 4 + routeHits.length * 3 + keywordScore;
    const anchored = pathScore > 0 || definitionHits.length || referenceHits.length || routeHits.length;
    return { path, entry, definitionHits, referenceHits, routeHits, score, anchored, test: matchesTest(path) };
  }).sort((a, b) => b.score - a.score);
  const exactDefinitions = ranked.filter(item => item.definitionHits.length);
  const focused = operation === 'lookup' && terms.length === 1 && exactDefinitions.length > 0 && !flags.expand;
  const seeds = file ? [file] : symbol ? ranked.filter(item => item.definitionHits.length).slice(0, 12).map(item => item.path) :
    (focused ? exactDefinitions : ranked.filter(item => item.anchored && item.score >= 6))
      .slice(0, focused ? 12 : 3).map(item => item.path);
  if (focused && exactDefinitions.length > seeds.length) omitted.add('symbol definition seed limit');
  if (symbol && ranked.filter(item => item.definitionHits.length).length > 12) omitted.add('symbol definition seed limit');
  if (symbol && !seeds.length) omitted.add('symbol definition unresolved');
  const directConsumers = focused ? new Set(seeds.flatMap(path =>
    (edges.incoming.get(path) ?? []).map(edge => edge.from))) : new Set();
  const callerAnchors = ranked.filter(item => directConsumers.has(item.path) &&
    !item.test && item.referenceHits.some(row => row[0] === 'call')).slice(0, 12).map(item => item.path);
  const { distances, evidence } = operation === 'lookup' && depth === 0 ?
    { distances: new Map(seeds.map(path => [path, 0])), evidence: new Map() } :
    focused ? lookupPaths(seeds, callerAnchors, edges, entries, depth, matchesTest) :
    traverse(seeds, edges, depth, operation === 'impact' ? 'in' : 'both');
  // At the default trace frontier, include direct tests of reached consumers.
  // Keep explicit depth limits literal and avoid walking beyond those tests.
  if (operation !== 'lookup' && !flags.depth && depth < 5) {
    for (const [path, distance] of [...distances]) {
      if (distance !== depth || matchesTest(path)) continue;
      for (const edge of edges.incoming.get(path) ?? []) {
        if (!matchesTest(edge.from) || distances.has(edge.from)) continue;
        if (distances.size >= 96) {
          omitted.add('related test traversal limit');
          break;
        }
        distances.set(edge.from, depth + 1);
        evidence.set(edge.from, edge);
      }
    }
  }
  const results = ranked.filter(item => {
    if (distances.has(item.path)) return true;
    if (symbol) {
      if (item.definitionHits.length || item.referenceHits.length) return true;
      if (item.score > 0 && item.entry.analysis !== 'ast') {
        if (!exactDefinitions.length || flags.expand || item.entry.analysis === 'fallback') return true;
        omitted.add('keyword-only context available with --expand');
      }
      return false;
    }
    if (operation !== 'lookup' || item.score <= 0) return false;
    if (!focused || item.anchored || item.entry.analysis === 'fallback') return true;
    omitted.add('keyword-only context available with --expand');
    return false;
  });
  for (const item of results) {
    const distance = distances.get(item.path);
    if (distance !== undefined) item.score += distance === 0 ? (file ? 1000 : 18) : 14 - distance * 2;
    if (item.test) item.score += 3;
    if (item.entry.changed) item.score += 2;
    item.score += Math.min(3, memoryHits(item.entry));
  }
  results.sort((a, b) => b.score - a.score);
  const output = [];
  const checkedEdges = new Map();
  let consumed = offset;
  for (const item of results.slice(offset, offset + limit)) {
    if (!budget()) {
      omitted.add('retrieval time limit');
      break;
    }
    const candidateOffset = consumed++;
    const { path, entry, definitionHits, referenceHits, routeHits } = item;
    const lines = excerpt(repo, path, entry, indexed);
    if (!lines) continue;
    const connection = evidence.get(path);
    if (connection && connection.from !== path) {
      if (!checkedEdges.has(connection.from)) {
        checkedEdges.set(connection.from,
          fingerprint(repo.root, connection.from, repo.device) === entries.get(connection.from)?.fingerprint);
      }
      if (!checkedEdges.get(connection.from)) {
        omitted.add('dependency evidence changed during retrieval');
        continue;
      }
    }
    const candidates = new Set([...definitionHits, ...referenceHits, ...routeHits].slice(0, 6).map(row => row[2]));
    if (connection?.from === path) candidates.add(connection.start);
    for (let i = 0; i < lines.length && candidates.size < (flags.expand ? 4 : 2); i++) {
      if (matcher.test(lines[i])) candidates.add(i + 1);
    }
    if (!candidates.size && entry.definitions.length) candidates.add(entry.definitions[0][2]);
    if (!candidates.size && lines.length && distances.has(path)) candidates.add(1);
    if (!candidates.size && !path.toLowerCase().split(/[^a-z0-9_$]+/).some(part => terms.includes(part))) {
      omitted.add('keyword candidates without source evidence');
      continue;
    }
    const outgoing = edges.outgoing.get(path) ?? [];
    const bucket = outgoing.filter(edge => edge !== connection &&
      (!focused || !edge.to || distances.has(edge.to)));
    if (bucket.length > 8 || definitionHits.length > 4 ||
        referenceHits.length > 4 || routeHits.length > 4) omitted.add('per-result evidence limit');
    output.push({ path, candidateOffset, test: item.test, analysis: entry.analysis, worktreeDiffersFromIndex: entry.changed,
      distance: distances.get(path), connection,
      definitions: definitionHits.slice(0, 4).map(location),
      references: referenceHits.slice(0, 4).map(row => ({ ...location(row), confidence: 'name-only' })),
      routes: routeHits.slice(0, 4).map(row => ({ ...location(row), confidence: 'heuristic' })),
      dependencies: bucket.slice(0, 8),
      excerpts: excerpts(lines, matcher, candidates, flags.expand ? 4 : 2),
    });
  }
  const nextOffset = consumed < results.length ? consumed : null;
  if (nextOffset !== null) omitted.add('result page limit');
  const unresolved = [...edges.outgoing.values()].flat().filter(edge => !edge.to).length;
  if (unresolved) omitted.add('unresolved imports in indexed scope');
  return { operation, ...(focused ? { selection: 'focused' } : {}), ...(repo.scope ? { scope: repo.scope } : {}),
    indexedFiles: entries.size, cache: info, unresolved, candidates: results.length,
    offset, limit, nextOffset, requirements, results: output };
}

export function repoMap(repo, options, indexed, edges = graph(indexed.entries, loadAliases(repo, indexed.entries))) {
  const { entries, info } = indexed;
  const { offset, limit, focus = [] } = options;
  const scores = rankFiles(entries, edges, focus);
  const ranked = [...entries].map(([path, entry]) => ({
    path, entry, score: scores.get(path) ?? 0,
    inDegree: (edges.incoming.get(path) ?? []).length,
    outDegree: (edges.outgoing.get(path) ?? []).filter(edge => edge.to).length,
  })).sort((a, b) => b.score - a.score || b.inDegree - a.inDegree || a.path.localeCompare(b.path, 'en'));
  const output = [];
  let consumed = offset;
  for (const item of ranked.slice(offset, offset + limit)) {
    if (!budget()) {
      omitted.add('retrieval time limit');
      break;
    }
    const candidateOffset = consumed++;
    const { path, entry, score, inDegree, outDegree } = item;
    output.push({
      path, candidateOffset, score, test: matchesTest(path), analysis: entry.analysis, inDegree, outDegree,
      exports: entry.definitions.filter(row => row[0] === 'export').slice(0, 8).map(row => ({ name: row[1], line: row[2] })),
      symbols: entry.definitions.filter(row => row[0] !== 'export').slice(0, 10).map(row => ({ kind: row[0], name: row[1], line: row[2] })),
      routes: entry.routes.slice(0, 6).map(row => ({ method: row[0], path: row[1], line: row[2] })),
    });
  }
  const nextOffset = consumed < ranked.length ? consumed : null;
  if (nextOffset !== null) omitted.add('result page limit');
  return {
    operation: 'map', ...(repo.scope ? { scope: repo.scope } : {}),
    indexedFiles: entries.size, cache: info, candidates: ranked.length,
    offset, limit, nextOffset, results: output,
  };
}

export function fitReport(report, bytes, render) {
  const page = () => ({ ...report, incomplete: [...omitted] });
  while (Buffer.byteLength(render(page())) > bytes) {
    const rows = report.results ?? report.records;
    if (report.selection === 'file' && rows[0].excerpts.length > 1) {
      rows[0].excerpts.pop();
      report.nextOffset = report.offset +
        rows[0].excerpts.reduce((count, range) => count + range.end - range.start + 1, 0);
    } else if (rows?.length > 1) {
      const dropped = rows.pop();
      report.nextOffset = dropped.candidateOffset ?? report.offset + rows.length;
    } else if (report.requirements?.length) report.requirements.pop();
    else throw new Error('Result does not fit the output budget; use a larger --bytes.');
    omitted.add('output byte limit');
  }
  return page();
}

function write(report, bytes) {
  const render = page => JSON.stringify(page) + '\n';
  writeFileSync(1, render(fitReport(report, bytes, render)));
}

export function advanced(args) {
  if (process.platform !== 'linux') throw new Error('Linux with procfs is required.');
  const options = parseArgs(args);
  const { operation, action, flags, path, bytes } = options;
  if (operation === 'lookup' && flags.file) {
    withRepository(path, repo => write(fileLookup(repo, options), bytes));
    return;
  }
  const retrieval = ['lookup', 'trace', 'impact', 'map'].includes(operation);
  const memoryRead = operation === 'memory' && ['list', 'get'].includes(action);
  const cacheInspect = operation === 'cache' && action === 'inspect';
  if (operation === 'cache' && !cacheInspect && (action !== 'rebuild' || !flags.confirm)) {
    throw new Error('Use cache inspect or cache rebuild --confirm.');
  }
  const readOnly = flags['read-only'] || memoryRead || cacheInspect;
  withRepository(path, repo => {
    function retrieve(state, transient) {
      if (operation === 'memory') return memoryCommand(action, options, repo, state);
      if (cacheInspect) return inspectCache(state);
      const indexed = buildIndex(repo, state, { rebuild: operation === 'cache', refresh: flags.refresh,
        readOnly: readOnly || transient, allowTransient: retrieval,
        priorities: words((flags.query ?? flags.symbol ?? flags.file ?? '').slice(0, 240)).slice(0, 10) });
      if (operation === 'map') return repoMap(repo, options, indexed);
      return retrieval ? context(repo, state, options, indexed) :
        { indexedFiles: indexed.entries.size, cache: indexed.info };
    }
    let report;
    let entered = false;
    try {
      report = withState(path, repo.identity, state => {
        entered = true;
        return retrieve(state, false);
      }, readOnly);
    } catch (error) {
      if (!storageUnavailable(error)) throw error;
      if (!retrieval) {
        const phase = entered ? operation + ' storage' : operation + ' project state access';
        const effect = operation === 'memory' && !memoryRead ? ' Memory persistence was not confirmed.' : '';
        throw new Error(phase + ' blocked (' + error.code + ').' + effect);
      }
      if (entered) throw error;
      omitted.add('project cache state access blocked (' + error.code + '); using transient index');
      if (flags.memory) omitted.add('requested memory could not be read');
      report = retrieve(null, true);
    }
    write(report, bytes);
  }, false, undefined, options.scope);
}
