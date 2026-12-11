import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonicalRoot, storageUnavailable, withRepository } from './repository.mjs';
import { withState } from './state.mjs';
import { audit } from './quality/audit.mjs';
import { checks, obtain, revise, specification, tasks, text, validTaskId } from './quality/records.mjs';
import { comparison, snapshot, structure } from './quality/snapshot.mjs';
import { availability, freshness, verify } from './quality/verify.mjs';
import { recordVisual, visualCheck } from './quality/visual.mjs';

const actions = ['init', 'revise', 'list', 'show', 'delete', 'audit', 'save-findings', 'review', 'record-review', 'verify', 'visual', 'gate', 'checks'];
const mutations = new Set(['init', 'revise', 'delete', 'save-findings', 'record-review', 'verify', 'visual']);
const usage = 'Usage: quality.mjs init|revise|list|show|delete|audit|save-findings|review|record-review|verify|visual|gate|checks --root PATH [--task ID] [--request JSON]';

function args(values) {
  const [action, ...options] = values;
  if (!actions.includes(action)) throw new Error(usage);
  const flags = new Map();
  for (let i = 0; i < options.length; i += 2) {
    if (!['--root', '--task', '--request'].includes(options[i]) || flags.has(options[i]) || !options[i + 1]) {
      throw new Error('Invalid or repeated quality command option.');
    }
    flags.set(options[i], options[i + 1]);
  }
  if (action === 'checks' && !flags.size) return { action };
  if (!flags.has('--root')) throw new Error('An approved --root must be explicit.');
  const taskId = flags.get('--task');
  if (action === 'list') {
    if (taskId !== undefined || flags.has('--request')) throw new Error('List accepts only --root.');
  } else if (!(action === 'audit' && taskId === undefined) && !validTaskId(taskId)) {
    throw new Error('Use a task ID with up to 40 lowercase letters, digits and hyphens.');
  }
  let request;
  const encoded = flags.get('--request');
  if (encoded !== undefined) {
    if (Buffer.byteLength(encoded) > 16000) throw new Error('Quality input exceeds 16000 bytes.');
    try { request = JSON.parse(encoded); } catch { throw new Error('Invalid quality request JSON.'); }
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Request must be an object.');
  }
  if (mutations.has(action) && !request || action === 'audit' && !request) {
    throw new Error('This action requires a structured --request.');
  }
  return { action, taskId, request, root: canonicalRoot(flags.get('--root')) };
}

function summary(task) {
  const { id, project, spec, createdAt, updatedAt, revisions } = task;
  return { id, project, spec, createdAt, updatedAt, revision: revisions.length };
}

function gate(task, current) {
  const evidence = task.evidence.map(record => freshness(record, current));
  const passed = new Set(evidence.filter(record => record.status === 'passed').map(record => record.id));
  const unfinished = task.spec.items.filter(item => item.origin !== 'agent' && item.status !== 'superseded' &&
    item.status !== 'verified').map(({ id, status }) => ({ id, status }));
  const unsupported = task.spec.items.filter(item => item.origin !== 'agent' && item.status === 'verified' &&
    (!item.checks.some(check => passed.has(check)) ||
      ['requirement', 'acceptance'].includes(item.kind) &&
        item.checks.every(check => check.endsWith('-syntax')))).map(item => item.id);
  const requiredChecks = task.spec.checks.map(id => ({ id,
    status: evidence.find(record => record.id === id)?.status ?? 'unverified' }));
  const currentHashes = new Map(current.files.map(file => [file.path, file.hash]));
  const independentClear = current.complete && task.review?.kind === 'independent' &&
    task.review.result === 'clear' && task.review.fingerprint === current.fingerprint &&
    task.review.revision === task.revisions.length;
  const significant = task.findings.filter(row =>
    ['medium', 'high', 'critical'].includes(row.severity) &&
    (!independentClear || row.status !== 'resolved-by-author' ||
      row.references.some(ref => currentHashes.get(ref.path) !== ref.hash) ||
      task.findingsFingerprint !== current.fingerprint)).map(row => row.id);
  const review = !task.spec.requireReview ? 'not-required' : !task.review ? 'missing' :
    task.review.fingerprint !== current.fingerprint || task.review.revision !== task.revisions.length ||
      !current.complete ? 'stale-or-unverified' :
      task.review.kind === 'independent' && task.review.result === 'clear' ? 'recorded-independent-claim' : 'follow-up-required';
  const needsReview = task.spec.requireReview && review !== 'recorded-independent-claim';
  const incomplete = !current.complete || unfinished.length || unsupported.length ||
    significant.length || needsReview || requiredChecks.some(check => check.status !== 'passed') ||
    evidence.some(record => ['failed', 'stale'].includes(record.status));
  return {
    ...summary(task), status: incomplete ? 'incomplete' : 'no-listed-blockers',
    reportOnly: true, fingerprint: current.fingerprint, completeInventory: current.complete,
    limits: current.limits, unfinished, unsupportedCompletions: unsupported, requiredChecks,
    evidence, significantOpenFindings: significant, review,
    interpretations: task.spec.items.filter(item => item.origin === 'agent' && item.status !== 'superseded'),
  };
}

function verifiedRecord(repo, root, request, current, identity) {
  if (Object.keys(request).some(key => !['check', 'status', 'reason'].includes(key))) {
    throw new Error('Unsupported verification field; executable and arguments are fixed by the selected check.');
  }
  if (!checks.includes(request.check)) throw new Error('Unknown verification check.');
  if (request.status !== undefined) {
    if (!['unverified', 'blocked', 'not-applicable'].includes(request.status) || !text(request.reason)) {
      throw new Error('Manual records can only mark unverified, blocked or not-applicable checks with a reason.');
    }
    const now = new Date().toISOString();
    return { id: request.check, status: request.status, workspace: repo.identity, fingerprint: current.fingerprint,
      executable: null, args: [], exitStatus: null, diagnostics: [], startedAt: now, finishedAt: now,
      limits: [request.reason, 'Manual disposition; no process executed.'] };
  }
  if (request.check === visualCheck) throw new Error('Use the visual action and a typed capture request for this check.');
  const outcome = verify(repo, request.check, current);
  if (!outcome.executable) return outcome;
  let after;
  try { after = withRepository(root, snapshot, true, identity); }
  catch {
    return { ...outcome, status: 'unverified', limits: [...outcome.limits, 'Post-check fingerprint unavailable.'] };
  }
  if (!after.complete || after.fingerprint !== current.fingerprint) {
    return { ...outcome, status: after.complete ? 'stale' : 'unverified',
      limits: [...outcome.limits, 'Post-check fingerprint differs or is incomplete.'] };
  }
  return outcome;
}

function execute(repo, state, options) {
  const { action, taskId, request, root, identity } = options;
  if (action === 'audit') return audit(repo, request, taskId ? obtain(tasks(state), taskId).spec : null);
  function work() {
    const store = tasks(state);
    if (action === 'init') {
      if (store.length >= 12 || store.some(task => task.id === taskId)) throw new Error('Task already exists or task limit reached.');
      const spec = specification(request);
      const baseline = snapshot(repo);
      const { profiles } = structure(repo, state, baseline);
      const now = new Date().toISOString();
      const task = { id: taskId, project: state.project, spec, baseline, profiles, createdAt: now,
        updatedAt: now, revisions: [], evidence: [], findings: [] };
      store.push(task);
      state.put('quality', store);
      return { ...summary(task), baseline: baseline.fingerprint, limits: baseline.limits };
    }
    if (action === 'list') {
      return {
        tasks: store.map(item => ({
          ...summary(item),
          baseline: item.baseline.fingerprint,
          findingCount: item.findings.length,
          evidenceCount: item.evidence.length,
          hasReview: Boolean(item.review),
        })),
      };
    }
    const task = obtain(store, taskId);
    if (action === 'show') return { ...summary(task), revisions: task.revisions,
      baseline: task.baseline.fingerprint, findingCount: task.findings.length };
    if (action === 'revise') {
      revise(task, request);
      state.put('quality', store);
      return summary(task);
    }
    if (action === 'delete') {
      if (Object.keys(request).some(key => key !== 'confirm') || request.confirm !== true) {
        throw new Error('Explicit confirmation is required to delete the quality task.');
      }
      state.put('quality', store.filter(row => row !== task));
      return { deleted: taskId };
    }
    const current = snapshot(repo);
    if (action === 'gate') return gate(task, current);
    if (action === 'review') {
      return { ...summary(task), fingerprint: current.fingerprint,
        ...comparison({ ...task, ...task.spec }, current, structure(repo, state, current)),
        verification: task.evidence.map(record => freshness(record, current)),
        workflow: 'Send these facts and source references to an authorized read-only reviewer. Inspect actual diffs in AGY.' };
    }
    let result;
    if (action === 'verify') {
      result = verifiedRecord(repo, root, request, current, identity);
      task.evidence = [...task.evidence.filter(record => record.id !== result.id), result];
    } else if (action === 'save-findings') {
      result = audit(repo, request, task.spec);
      task.findings = result.findings;
      task.findingsFingerprint = current.fingerprint;
    } else if (action === 'record-review') {
      if (!['independent', 'self'].includes(request.kind) ||
          !['clear', 'issues', 'unverified'].includes(request.result) ||
          !text(request.provenance, 200) || !text(request.summary)) throw new Error('Invalid reviewer record.');
      result = { kind: request.kind, result: request.result, provenance: request.provenance,
        summary: request.summary, fingerprint: current.fingerprint, revision: task.revisions.length,
        recordedAt: new Date().toISOString(), authority: 'explicit author attestation; identity not authenticated' };
      task.review = result;
    }
    state.put('quality', store);
    return result;
  }
  return mutations.has(action) ? state.locked('quality', work) : work();
}

export function runQuality(options) {
  const { action, root, taskId, identity } = options;
  if (action === 'checks') return availability();
  return withRepository(root, repo => action === 'visual' ? recordVisual(repo, options) :
    action === 'audit' && taskId === undefined ? execute(repo, null, options) :
      withState(root, repo.identity, state => execute(repo, state, options), !mutations.has(action)), true, identity);
}

async function cli() {
  if (process.platform !== 'linux') throw new Error('Linux with procfs is required.');
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--help') writeFileSync(1, usage + '\n');
  else {
    const result = await runQuality(args(argv));
    const output = JSON.stringify(result) + '\n';
    if (Buffer.byteLength(output) > 64000) {
      throw new Error('Quality output limit exceeded; use a smaller task or finding set.');
    }
    writeFileSync(1, output);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await cli(); }
  catch (error) {
    const message = storageUnavailable(error) ? 'Storage or sandbox access blocked (' + error.code +
      '); persistence was not confirmed. Use native reads without sandbox bypass.' : error.code ?? error.message;
    writeFileSync(2, 'Quality unavailable: ' + message + '\n');
    process.exitCode = 1;
  }
}
