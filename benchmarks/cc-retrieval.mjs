// Read-only replay against a trusted Criesma Cristal checkout. No model calls.
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(process.argv[2]);
const server = realpathSync(process.argv[3] ?? fileURLToPath(new URL('../mcp/server.mjs', import.meta.url)));
const terms = ['send_dare', 'respond_dare', 'moderate_dare', 'generate_assignments', 'my_buddy', 'set_reveal', 'event_date', 'useAuth'];
const scope = ['src', 'supabase'];
const expected = terms.map(q => execFileSync('git', ['grep', '-l', '-F', q, '--', ...scope],
  { cwd: root, encoding: 'utf8' }).trim().split('\n'));
const median = xs => {
  const sorted = xs.toSorted((a,b) => a-b);
  return Number(((sorted[Math.floor((xs.length-1)/2)] + sorted[Math.floor(xs.length/2)]) / 2).toFixed(2));
};
const results = {};
async function sample(mode) {
  const home = mkdtempSync(join(tmpdir(), 'agy-cc-'));
  const client = new Client({ name: 'cc-retrieval', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server, '--auto'], cwd: root,
    env: { HOME: home, XDG_STATE_HOME: home } });
  try {
    await client.connect(transport);
    const samples = [];
    for (let round = 0; round < 3; round++) {
      const row = { elapsed: 0, bytes: 0, matches: 0, extras: 0, hits: 0, partial: 0 };
      const run = async (name, args) => {
        const start = performance.now();
        const result = await client.callTool({ name: 'agy_' + name, arguments: args });
        row.elapsed += performance.now() - start;
        if (!result.structuredContent?.ok) throw new Error('Failed retrieval: ' + name);
        row.bytes += Buffer.byteLength(result.content[0].text);
        const data = result.structuredContent.data;
        row.hits += data.cache?.hits ?? data.cacheHits ?? 0;
        if (data.incomplete?.length) row.partial++;
        return data.results;
      };
      const combined = mode === 'investigate' && await run(mode, { task: terms.join(' '), scope });
      for (const [i, query] of terms.entries()) {
        const rows = combined || await run(mode, { query, scope });
        const found = new Set(rows.filter(r => r.text?.includes(query) || r.excerpts?.some(e => e.text.includes(query))).map(r => r.path));
        row.matches += expected[i].filter(path => found.has(path)).length;
        if (!combined) row.extras += rows.filter(r => !expected[i].includes(r.path)).length;
      }
      if (combined) delete row.extras;
      row.elapsed = Number(row.elapsed.toFixed(2));
      samples.push(row);
    }
    results[mode] = { samples, medianMs: median(samples.map(x => x.elapsed)) };
  } finally {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  }
}
await sample('context');
if (process.argv[4] !== '--legacy') await sample('investigate');
console.log(JSON.stringify({ expected: expected.flat().length, results }));
