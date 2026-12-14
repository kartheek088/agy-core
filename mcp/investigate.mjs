import { createHash } from 'node:crypto';
import { budget, omitted, MAX_SOURCE } from '../scripts/repository.mjs';
import { excerpt } from '../scripts/intelligence.mjs';
import { words } from '../scripts/index.mjs';

const stop = new Set('the and for with how does what where find explain investigate work across this repository'.split(' '));
const size = data => Buffer.byteLength(JSON.stringify({ ok: true, data }));

// Keep one ranked source window per matching region. Each term gets a turn
// before extra matches can consume the response budget.
export function investigate(repo, indexed, { task, bytes, known = [] }) {
  const all = [...new Set(words(task))].filter(word => !stop.has(word));
  if (!all.length) throw new Error('Provide specific identifiers or feature keywords.');
  const terms = all.slice(0, 10);
  if (terms.length < all.length) omitted.add('query term limit');
  bytes ??= Math.min(8000, 2000 + 1000 * terms.length);
  const groups = terms.map(() => []);
  const seen = new Set(known);
  const expansions = new Map();
  let remaining = MAX_SOURCE;
  for (const [path, entry] of indexed.entries) {
    if (!budget()) { omitted.add('retrieval time limit'); break; }
    if (/(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path)) continue;
    const lines = excerpt(repo, path, entry, indexed);
    if (!lines) continue;
    remaining -= Buffer.byteLength(lines.join('\n'));
    if (remaining < 0) { omitted.add('investigation source limit'); break; }
    const best = terms.map(() => null);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].toLowerCase();
      for (const [j, term] of terms.entries()) {
        const hit = line.indexOf(term);
        if (hit < 0) continue;
        const exact = !/[\w$]/.test(line[hit - 1] ?? '') && !/[\w$]/.test(line[hit + term.length] ?? '');
        const score = 4 * Number(exact) + 2 * Number(/\b(function|class|def|const)\b/.test(line)) +
          Number(!path.endsWith('.md'));
        if (best[j] && best[j].score >= score) continue;
        best[j] = { i, hit, score };
      }
    }
    const windows = [];
    for (const [j, match] of best.entries()) {
      if (!match) continue;
      const { i, hit, score } = match;
      const def = entry.definitions.find(row => row[2] === i + 1 && row[1].toLowerCase() === terms[j]);
      let end = i + 1;
      const js = /\.[cm]?[jt]sx?$/.test(path) &&
        /^(?:\s*)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[\w$]+.*\{\s*$/.test(lines[i]);
      if (js) {
        const indent = lines[i].match(/^\s*/)[0];
        for (let k=i+1; k<Math.min(lines.length,i+16); k++) {
          if (lines[k].startsWith(indent+'}') && /^\};?\s*$/.test(lines[k].slice(indent.length))) {
            end=k+1;
            break;
          }
          if (lines[k].trim() && !/^\s/.test(lines[k].slice(indent.length))) break;
        }
        if (end===i+1) omitted.add('JS boundary uncertain');
      } else if (def && def[3] <= i + 16) end = Math.min(lines.length, def[3]);
      else if (/^\s*create (?:or replace )?function /i.test(lines[i])) {
        const limit = Math.min(lines.length, i + 16);
        const closed = () => lines.slice(i,end).join('\n').split('$$').length >= 3;
        while (end < limit && !closed() &&
          !/^\s*(create|drop|alter|grant|revoke)\s/i.test(lines[end])) end++;
        if (!closed()) omitted.add('SQL boundary uncertain');
      }
      let text = lines.slice(i, end).join('\n');
      // Reserve direct matches first. Spend remaining bytes on function bodies.
      let expansion;
      if (text.length > 1200 && end > i + 1) {
        if (Buffer.byteLength(text) < Math.min(bytes, 2001)) {
          const id = createHash('sha256').update(JSON.stringify([path, entry.hash, i, end, 0])).digest('hex').slice(0,16);
          expansion = {id, path, line:i+1, end, text};
        } else omitted.add('block exceeds response budget');
        end = i + 1;
        text = lines[i];
      }
      const start = text.length > 600 && end === i + 1 ? Math.max(0, hit - 160) : 0;
      if (end === i + 1 && text.length > 600) {
        text = text.slice(start, start + 600);
        omitted.add('long line shortened');
      }
      const id = createHash('sha256').update(JSON.stringify([path, entry.hash, i, end, start])).digest('hex').slice(0, 16);
      if (expansion) expansions.set(id, expansion);
      windows.push({ j, score, row: { id, path, line: i + 1, end, ...(start ? { column: start + 1 } : {}), text } });
    }
    // A small module with several hits often costs less than its separate
    // windows plus repeated paths and IDs. Only merge when the wire size falls.
    const unique = new Map(windows.map(w => [w.row.id, w.row]));
    if (unique.size > 1 && lines.length <= 16) {
      const text = lines.join('\n');
      const id = createHash('sha256').update(JSON.stringify([path, entry.hash, 0, lines.length, 0])).digest('hex').slice(0,16);
      const whole = {id, path, line:1, end:lines.length, text};
      if (text.length<=600 && ![...unique.keys()].some(key=>seen.has(key)) &&
          Buffer.byteLength(JSON.stringify(whole)) < Buffer.byteLength(JSON.stringify([...unique.values()]))) {
        for (const window of windows) window.row=whole;
      }
    }
    // Route contained hits to the same complete window even if the inner
    // identifier was requested first. Never merge across files or revisions.
    for (const {j, score, row} of windows) {
      let outer = row;
      for (const candidate of windows) {
        const block = candidate.row;
        if (block.end > block.line && block.line <= outer.line && block.end >= outer.end) outer = block;
      }
      groups[j].push({score, row:outer});
    }
  }
  for (const group of groups) group.sort((a,b) => b.score - a.score);
  const data = { indexedFiles: indexed.entries.size, cacheHits: indexed.info.hits, results: [], incomplete: [],
    unmatched: terms.filter((_, j) => !groups[j].length), unreturned: [] };
  const sent = new Set();
  const rows = [];
  for (let n = 0; n < Math.max(...groups.map(g => g.length)); n++) {
    for (const group of groups) {
      const row = group[n]?.row;
      if (!row || sent.has(row.id)) continue;
      sent.add(row.id);
      rows.push(row);
    }
  }
  for (const row of rows) {
    const { text, ...ref } = row;
    data.results.push(seen.has(row.id) ? { ...ref, reused: true } : row);
    if (size(data) > bytes) { data.results.pop(); omitted.add('output byte limit'); }
  }
  function coverage() {
    const returned = new Set(data.results.map(r => r.id));
    data.unreturned = terms.filter((_, j) => groups[j].length && !groups[j].some(x => returned.has(x.row.id)));
    data.incomplete = [...omitted];
  }
  const pending = data.results.filter(row => expansions.has(row.id));
  if (pending.length) omitted.add('long block shortened');
  coverage();
  while (size(data) > bytes && data.results.length) {
    data.results.pop();
    omitted.add('output byte limit');
    coverage();
  }
  for (const [index, row] of data.results.entries()) {
    const full = expansions.get(row.id);
    if (!full) continue;
    const {text, ...ref} = full;
    data.results[index] = seen.has(full.id) ? {...ref,reused:true} : full;
    if (size(data) > bytes) data.results[index] = row;
  }
  if (pending.length) {
    // A newly expanded body can subsume a separate hit later in the same file.
    data.results = data.results.filter(row => !data.results.some(other =>
      other.path === row.path && other.line <= row.line && other.end >= row.end &&
      other.end - other.line > row.end - row.line));
  }
  if (pending.length && !data.results.some(row => expansions.has(row.id))) {
    data.incomplete = data.incomplete.filter(reason => reason !== 'long block shortened');
  }
  if (size(data) > bytes) throw new Error('Increase the investigation byte budget.');
  return data;
}
