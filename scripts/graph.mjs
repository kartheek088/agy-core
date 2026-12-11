import { posix } from 'node:path';
import { budget, MAX_FILE, omitted, read, textSource } from './repository.mjs';

const suffixes = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.mts', '.cts'];
const testPath = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)|[._-](?:test|spec)\.|(?:^|\/)test_/i;

function stripJsonc(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (lineComment) {
      if (ch === '\n') { lineComment = false; out += ch; }
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i++; }
      else if (ch === '\n') out += ch;
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function resolveCandidate(base, files, allowDirect = true) {
  if (allowDirect && files.has(base)) return base;
  const transpiled = /\.(?:js|mjs|cjs)$/.test(base) ? base.slice(0, -posix.extname(base).length) : base;
  for (const candidate of [...(allowDirect ? suffixes.map(ext => transpiled + ext) : []),
    ...suffixes.map(ext => posix.join(base, 'index' + ext))]) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

function firstTarget(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string');
  if (value && typeof value === 'object') {
    for (const key of ['import', 'node', 'browser', 'default', 'types']) {
      if (Object.hasOwn(value, key)) {
        const nested = firstTarget(value[key]);
        if (nested.length) return nested;
      }
    }
  }
  return [];
}

function matchPattern(pattern, spec) {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === spec ? '' : null;
  if (pattern.indexOf('*', star + 1) !== -1) return null;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (spec.length < prefix.length + suffix.length) return null;
  if (!spec.startsWith(prefix) || !spec.endsWith(suffix)) return null;
  return spec.slice(prefix.length, spec.length - suffix.length);
}

export function loadAliases(repo, entries) {
  const configs = [...entries.keys()].filter(path =>
    /(?:^|\/)(?:tsconfig|jsconfig|package)\.json$/i.test(path)).sort((a, b) => a.length - b.length).slice(0, 16);
  if (!configs.length) return null;
  const byDir = new Map();
  for (const path of configs) {
    if (!budget()) break;
    const bytes = read(repo.root, path, MAX_FILE, repo.device);
    const body = bytes && textSource(bytes);
    if (typeof body !== 'string') continue;
    const dir = posix.dirname(path);
    const name = posix.basename(path).toLowerCase();
    try {
      if (name === 'package.json') {
        const parsed = JSON.parse(body);
        if (parsed?.imports && typeof parsed.imports === 'object' && !Array.isArray(parsed.imports)) {
          const current = byDir.get(dir) ?? {};
          current.imports = Object.entries(parsed.imports).slice(0, 64);
          byDir.set(dir, current);
        }
      } else {
        const parsed = JSON.parse(stripJsonc(body));
        if (parsed?.extends) omitted.add('tsconfig extends outside static alias scope');
        const opts = parsed?.compilerOptions;
        if (opts && typeof opts === 'object') {
          const baseUrl = typeof opts.baseUrl === 'string' ? opts.baseUrl : null;
          const paths = opts.paths && typeof opts.paths === 'object' && !Array.isArray(opts.paths)
            ? Object.entries(opts.paths).filter(([, v]) => Array.isArray(v)).slice(0, 64) : null;
          if (baseUrl !== null || paths?.length) {
            const current = byDir.get(dir) ?? {};
            current.ts ??= { baseUrl: baseUrl ?? '.', paths: paths ?? [] };
            byDir.set(dir, current);
          }
        }
      }
    } catch { /* Ignore malformed configuration files. */ }
  }
  return byDir.size ? byDir : null;
}

function resolveAlias(path, spec, files, aliases) {
  for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
    const config = aliases.get(dir);
    if (config) {
      if (spec.startsWith('#') && config.imports) {
        for (const [pattern, rawTargets] of config.imports) {
          const captured = matchPattern(pattern, spec);
          if (captured === null) continue;
          for (const target of firstTarget(rawTargets)) {
            if (!target.startsWith('./')) continue;
            const resolved = resolveCandidate(posix.join(dir, target.replace('*', captured)), files);
            if (resolved) return [resolved, 'heuristic'];
          }
        }
      }
      if (!spec.startsWith('#') && config.ts) {
        const root = posix.join(dir, config.ts.baseUrl || '.');
        for (const [pattern, targets] of config.ts.paths) {
          const captured = matchPattern(pattern, spec);
          if (captured === null) continue;
          for (const target of targets) {
            if (typeof target !== 'string') continue;
            const resolved = resolveCandidate(posix.join(root, target.replace('*', captured)), files);
            if (resolved) return [resolved, 'heuristic'];
          }
        }
        if (config.ts.baseUrl) {
          const resolved = resolveCandidate(posix.join(root, spec), files);
          if (resolved) return [resolved, 'heuristic'];
        }
      }
    }
    if (dir === '.') break;
  }
  return null;
}

function resolveImport(path, kind, spec, files, aliases) {
  if (kind.startsWith('python')) {
    const dots = spec.match(/^\.+/)?.[0].length ?? 0;
    const name = spec.slice(dots).replaceAll('.', '/');
    if (!dots && kind === 'python-member') return null;
    const base = dots ? posix.join(posix.dirname(path), ...Array(dots - 1).fill('..'), name || '.') : name;
    for (const candidate of [base + '.py', posix.join(base, '__init__.py')]) {
      if (files.has(candidate)) return [candidate, 'heuristic'];
    }
    return null;
  }
  if (spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')) {
    const base = posix.join(posix.dirname(path), spec);
    if (files.has(base)) return [base, 'confirmed-static-path'];
    const resolved = resolveCandidate(base, files, spec !== '.' && spec !== '..');
    return resolved ? [resolved, 'heuristic'] : null;
  }
  return aliases ? resolveAlias(path, spec, files, aliases) : null;
}

export const location = ([kind, name, start, end, column, scope]) =>
  ({ kind, name, start, end, column, ...(scope ? { scope } : {}) });

export function graph(entries, aliases = null) {
  const outgoing = new Map();
  const incoming = new Map();
  let size = 0;
  for (const [path, entry] of entries) {
    if (!budget() || size >= 4000) {
      omitted.add('dependency graph budget');
      break;
    }
    const edges = [];
    for (const row of entry.imports) {
      if (size >= 4000) break;
      size++;
      const [kind, spec] = row;
      const resolution = resolveImport(path, kind, spec, entries, aliases);
      if (kind === 'python-member' && !resolution) continue;
      const edge = { from: path, ...location(row), to: resolution?.[0] ?? null,
        confidence: resolution?.[1] ?? 'unresolved' };
      edges.push(edge);
      if (edge.to) {
        if (!incoming.has(edge.to)) incoming.set(edge.to, []);
        incoming.get(edge.to).push(edge);
      }
    }
    outgoing.set(path, edges);
  }
  if (size >= 4000) omitted.add('dependency graph budget');
  return { outgoing, incoming };
}

export function rankFiles(entries, { outgoing, incoming }, focusFiles = []) {
  const focus = new Set(focusFiles);
  const paths = [...entries.keys()];
  const priors = new Map();
  let ranks = new Map();
  for (const path of paths) {
    const entry = entries.get(path);
    let prior = 1;
    if (entry.routes.length) prior += 0.5;
    if (/(?:^|\/)(?:index|main|app|server|cli|mod|lib)\.[^/]+$/i.test(path)) prior += 0.5;
    if (focus.has(path)) prior += 2;
    if (testPath.test(path)) prior = Math.max(0.2, prior - 0.6);
    priors.set(path, prior);
    ranks.set(path, prior);
  }
  const damping = 0.85;
  for (let step = 0; step < 5; step++) {
    const next = new Map(paths.map(path => [path, (1 - damping) * priors.get(path)]));
    for (const path of paths) {
      const targets = [...new Set((outgoing.get(path) ?? []).map(edge => edge.to).filter(to => to && to !== path))];
      if (!targets.length) continue;
      const share = (damping * ranks.get(path)) / targets.length;
      for (const to of targets) next.set(to, (next.get(to) ?? 0) + share);
    }
    ranks = next;
  }
  for (const path of paths) {
    const inDeg = (incoming.get(path) ?? []).length;
    if (inDeg) ranks.set(path, ranks.get(path) + Math.min(2, inDeg * 0.15));
  }
  const max = Math.max(1, ...ranks.values());
  return new Map(paths.map(path => [path, Math.round((ranks.get(path) / max) * 1000) / 10]));
}

export function traverse(seeds, { outgoing, incoming }, depth, direction, stopAtBranches = false) {
  const distances = new Map(seeds.map(path => [path, 0]));
  const evidence = new Map();
  const queue = [...seeds];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (!budget()) {
      omitted.add('dependency traversal time limit');
      break;
    }
    const path = queue[cursor];
    const distance = distances.get(path);
    const edges = [...(direction === 'out' ? [] : incoming.get(path) ?? []),
      ...(direction === 'in' ? [] : outgoing.get(path) ?? [])];
    const bounded = stopAtBranches && distance > 0 &&
      new Set(edges.filter(edge => edge.to && edge.to !== path).map(edge => edge.to)).size > 4;
    for (const edge of edges) {
      const next = edge.from === path ? edge.to : edge.from;
      if (!next || distances.has(next)) continue;
      if (bounded) {
        omitted.add('ambiguous dependency branches available with --expand');
        continue;
      }
      if (distance >= depth || queue.length >= 96) {
        omitted.add('dependency traversal limit');
        continue;
      }
      distances.set(next, distance + 1);
      evidence.set(next, edge);
      queue.push(next);
    }
  }
  return { distances, evidence };
}

export function lookupPaths(seeds, callers, edges, entries, depth, isTest) {
  const result = traverse(depth ? [...new Set([...seeds, ...callers])] : seeds, edges, depth, 'in');
  if (!depth) return result;
  function add(path, distance, edge) {
    if (distance > depth || result.distances.size >= 96) {
      omitted.add('dependency traversal limit');
      return;
    }
    if ((result.distances.get(path) ?? Infinity) <= distance) return;
    result.distances.set(path, distance);
    result.evidence.set(path, edge);
  }
  for (const seed of seeds) {
    const resolved = (edges.outgoing.get(seed) ?? []).some(edge => edge.to);
    // An input definition with no imports can still be part of a route that
    // calls a service. Follow that direct consumer forward, without walking
    // back through arbitrary siblings' consumers.
    const bridges = resolved ? [seed] : (edges.incoming.get(seed) ?? [])
      .map(edge => edge.from).filter(path => entries.get(path)?.routes.length);
    if (!resolved && !bridges.length) continue;
    const starts = [...new Set(bridges)].slice(0, 4);
    if (new Set(bridges).size > starts.length) omitted.add('route dependency bridge limit');
    const forward = traverse(starts, edges, depth - Number(!resolved), 'out', true);
    for (const [path, distance] of forward.distances) {
      if (!distance) continue;
      const level = distance + Number(!resolved);
      add(path, level, forward.evidence.get(path));
      for (const edge of edges.incoming.get(path) ?? []) {
        if (isTest(edge.from)) add(edge.from, level + 1, edge);
      }
    }
  }
  return result;
}
