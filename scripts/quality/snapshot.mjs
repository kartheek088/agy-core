import { MAX_FILE, MAX_FILES, MAX_SOURCE, budget, hasSensitiveContent, omitted, read, textSource } from '../repository.mjs';
import { digest } from '../state.mjs';
import { buildIndex } from '../index.mjs';
import { graph, loadAliases, traverse } from '../graph.mjs';
import { safeAsset, visualAsset } from '../visual/assets.mjs';

const testPath = /(?:^|\/)(?:tests?|__tests__|specs?)(?:\/|$)|[._-](?:test|spec)\.|(?:^|\/)test_/i;
const assertion = /^(?:assert|assert[A-Z_]\w*|equal|deepEqual|strictEqual|deepStrictEqual|expect|toBe|toEqual|toThrow)$/;

export function snapshot(repo) {
  const files = [];
  let bytes = 0;
  let unavailable = 0;
  const candidates = [...repo.qualityPaths].sort(([a], [b]) => a.localeCompare(b, 'en'));
  for (const [path, index] of candidates.slice(0, MAX_FILES)) {
    if (!budget() || bytes >= MAX_SOURCE) break;
    const binaryAsset = visualAsset(path) && !/\.svg$/i.test(path);
    const max = binaryAsset ? 1024 * 1024 : MAX_FILE;
    const content = read(repo.root, path, Math.min(max, MAX_SOURCE - bytes), repo.device);
    if (!content || (binaryAsset ? !safeAsset(path, content, hasSensitiveContent) : textSource(content) === null)) {
      unavailable++;
      files.push({ path, index, hash: null, missing: Boolean(repo.qualityPresent && !repo.qualityPresent.has(path)) });
      continue;
    }
    bytes += content.length;
    files.push({ path, index, hash: digest(content) });
  }
  const limits = [...omitted];
  if (unavailable) limits.push('tracked or untracked inputs unavailable, unsafe or excluded by content');
  if (repo.unknownInputs) limits.push('unsupported input types exist in the safe inventory');
  if (files.length < candidates.length) limits.push('verification inventory budget reached');
  return { files, fingerprint: digest(JSON.stringify([repo.indexIdentity, files])),
    index: repo.indexIdentity, limits, complete: limits.length === 0 };
}

export function structure(repo, state, capture) {
  const indexed = buildIndex(repo, state, { readOnly: true });
  const hashes = new Map(capture.files.map(file => [file.path, file.hash]));
  for (const [path, entry] of indexed.entries) {
    if (hashes.get(path) !== entry.hash) {
      indexed.entries.delete(path);
      omitted.add('structural summaries outside the verified snapshot');
    }
  }
  const edges = graph(indexed.entries, loadAliases(repo, indexed.entries));
  const profiles = [];
  for (const [path, entry] of indexed.entries) {
    if (entry.analysis !== 'ast' || entry.truncated) continue;
    const exports = entry.definitions.filter(row => row[0] === 'export').map(([,name, line]) => ({ name, line }));
    const assertions = testPath.test(path) ? entry.references.filter(row =>
      row[0] === 'call' && assertion.test(row[1])).map(row => row[2]) : null;
    profiles.push({ path, exports, assertions });
  }
  return { profiles, edges, indexedFiles: indexed.entries.size };
}

function within(path, scope) {
  return scope.some(prefix => path === prefix || path.startsWith(prefix + '/'));
}

export function comparison(task, current, structural) {
  const after = new Map(current.files.map(file => [file.path, file]));
  const before = new Map(task.baseline.files.map(file => [file.path, file]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const changes = [];
  for (const path of paths) {
    const a = before.get(path), b = after.get(path);
    if (a?.hash === b?.hash && a?.index === b?.index && a?.missing === b?.missing) continue;
    changes.push({ path, kind: !a ? 'added' : !b ? 'removed-from-inventory' :
      b.missing ? 'missing-worktree-file' : !b.hash ? 'unavailable' : 'modified',
    indexChanged: a?.index !== b?.index, worktreeChanged: a?.hash !== b?.hash,
    scope: within(path, task.outOfScope) || task.inScope.length && !within(path, task.inScope)
      ? 'outside-declared-scope' : 'in-scope-or-unspecified' });
  }
  const profiles = new Map(structural.profiles.map(row => [row.path, row]));
  const changed = new Set(changes.map(row => row.path));
  const leads = [];
  for (const original of task.profiles) {
    const now = profiles.get(original.path);
    if (!changed.has(original.path) || !now) continue;
    const newExports = new Set(now.exports.map(row => row.name));
    for (const item of original.exports) {
      if (!newExports.has(item.name)) leads.push({
        kind: 'export-removed', path: original.path, symbol: item.name, baselineLine: item.line,
        classification: 'review-lead', basis: 'parsed export name absent from current profile',
      });
    }
    if (original.assertions && now.assertions && now.assertions.length < original.assertions.length) {
      leads.push({ kind: 'assertion-call-count-decreased', path: original.path,
        baselineCount: original.assertions.length, observedCount: now.assertions.length,
        classification: 'review-lead', basis: 'recognized call names; inspect function and test behavior' });
    }
  }
  const seeds = changes.filter(row => structural.edges.incoming.has(row.path) ||
    structural.edges.outgoing.has(row.path)).slice(0, 12).map(row => row.path);
  const { evidence } = traverse(seeds, structural.edges, 2, 'both');
  const affected = [...evidence].map(([path, edge]) => ({ path, test: testPath.test(path), edge }));
  return { changes: changes.slice(0, 48), leads: leads.slice(0, 24), affected: affected.slice(0, 24),
    indexChanged: task.baseline.index !== current.index, indexedFiles: structural.indexedFiles,
    truncated: changes.length > 48 || leads.length > 24 || affected.length > 24 || changes.length > 12,
    limits: [...new Set([...task.baseline.limits, ...current.limits, ...omitted])],
    scope: 'safe staged and worktree inputs compared with the task baseline; inspect native Git diff for patches and changes already present when the task began' };
}
