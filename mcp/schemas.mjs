import { z } from 'zod';
import { hasSensitiveContent, safePath, MAX_FILE } from '../scripts/repository.mjs';
import { text } from '../scripts/quality/records.mjs';

export const object = z.strictObject;
export const empty = object({});
const integer = (min, max) => z.number().int().min(min).max(max);
const note = max => z.string().min(1).max(max).refine(value => text(value, max), 'Use plain, non-sensitive text.');
const oneOf = (...values) => z.enum(values);
const list = (item, max, min = 0) => z.array(item).min(min).max(max);
const path = z.string().min(1).max(320).refine(value => safePath(value) && !hasSensitiveContent(value),
  'Use a safe project-relative path.');
const query = note(240).refine(value => /[a-z\d_$]{2}/i.test(value) && !value.startsWith('--'), 'Provide a keyword query.');
const symbol = z.string().regex(/^[\w$]{1,160}$/);
const taskId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const recordId = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const line = integer(1, MAX_FILE + 1);
const revision = integer(1, 200);
const confirm = z.literal(true);
const limit = integer(1, 32).optional();
const depth = integer(0, 5).optional();
const target = { file: path.optional(), symbol: symbol.optional() };
const oneTarget = value => Boolean(value.file) !== Boolean(value.symbol);
const requireTarget = 'Provide exactly one file or symbol.';
const lookup = { query, file: path.optional(), limit, depth, expand: z.boolean().optional() };
const validLookup = value => !value.file || value.expand !== true && value.depth === undefined && value.memory !== true;
const fileLookupHint = 'A file-scoped query cannot use graph expansion, depth or memory.';
const graphOptions = { limit, depth, expand: z.boolean().optional() };
const offset = integer(0, 300).optional();
const scope = list(path, 4, 1).optional();

export const investigate = object({ task: query, scope, bytes: integer(2000, 16000).optional(),
  known: list(z.string().regex(/^[a-f0-9]{16}$/), 64).optional() });

export const context = object({ ...lookup, scope, offset: integer(0, MAX_FILE).optional(), memory: z.boolean().optional() })
  .refine(validLookup, fileLookupHint).refine(value => value.file || (value.offset ?? 0) <= 300,
    'Use an offset of at most 300 for repository-wide queries.');
export const trace = object({ symbol, scope, ...graphOptions, offset });
export const impact = object({ ...target, scope, ...graphOptions, offset }).refine(oneTarget, requireTarget);
export const map = object({ scope, focus: list(path, 8, 1).optional(), limit, offset, bytes: integer(2000, 24000).optional() });

const batchOperation = z.discriminatedUnion('op', [
  object({ op: z.literal('overview') }),
  object({ op: z.literal('visual'), file: path.optional(), limit: integer(1, 12).optional() }),
  object({ op: z.literal('map'), focus: list(path, 8, 1).optional(), limit }),
  object({ op: z.literal('lookup'), ...lookup }).refine(validLookup, fileLookupHint),
  object({ op: z.literal('trace'), symbol, ...graphOptions }),
  object({ op: z.literal('impact'), ...target, ...graphOptions }).refine(oneTarget, requireTarget),
  object({ op: z.literal('tests'), ...target, ...graphOptions }).refine(oneTarget, requireTarget),
  object({ op: z.literal('read'), file: path, start: line.optional(), end: line.optional() })
    .refine(value => (value.start ?? 1) <= MAX_FILE && (value.end ?? MAX_FILE) >= (value.start ?? 1),
      'Use an inclusive line range with end at or after start.'),
  object({ op: z.literal('changes'), file: path.optional(), limit: integer(1, 20).optional() }),
  object({ op: z.literal('memory'), query, limit: integer(1, 20).optional() }),
]);
export const batch = object({
  operations: list(batchOperation, 8, 1), scope, concurrency: integer(1, 4).optional(),
  bytes: integer(3000, 24000).optional(), timeoutMs: integer(100, 2000).optional(),
});

export const memory = object({ id: recordId.optional(), offset: integer(0, 64).optional(), limit: integer(1, 8).optional() })
  .refine(value => !value.id || value.offset === undefined && value.limit === undefined, 'Use either an ID or pagination.');
const reference = { path, start: line, end: line };
const memoryRecord = object({
  kind: oneOf('requirement', 'decision', 'constraint', 'status', 'completed', 'pending', 'verification', 'blocker'),
  trust: oneOf('user-confirmed', 'source-verified', 'hypothesis', 'superseded'),
  text: note(1200), provenance: note(200),
  references: list(object(reference).refine(value => value.end >= value.start, 'End must be at or after start.'), 6).optional(),
}).refine(value => value.trust !== 'source-verified' && value.kind !== 'verification' || value.references?.length > 0,
  'Source-verified and verification records require source references.');

export const memoryWrite = object({ confirm, change: z.discriminatedUnion('action', [
  object({ action: z.literal('add'), record: memoryRecord }),
  object({ action: z.literal('update'), id: recordId, record: memoryRecord }),
  object({ action: z.literal('delete'), id: recordId }),
  object({ action: z.literal('clear') }),
]) });

const count = integer(0, 100).optional();
export const route = object({
  intent: oneOf('edit', 'feature', 'debug', 'architecture', 'audit', 'review', 'ui', 'visual-audit', 'creative', 'game',
    'motion', 'ai', 'fullstack', 'research', 'document', 'analysis', 'project'),
  files: count, depth: count, outputs: count, independent: count, knownPaths: z.boolean().optional(),
  risks: list(oneOf('auth', 'production', 'credentials', 'destructive', 'outside-root', 'data-integrity', 'untrusted-input'), 7).optional(),
  profile: oneOf('trusted-local', 'untrusted', 'sensitive').optional(),
});
export const recovery = object({
  cause: oneOf('transient', 'permission', 'dependency', 'authentication', 'incompatible', 'ambiguity', 'deterministic'),
  retries: integer(0, 10), changed: z.boolean(), idempotent: z.boolean(),
});

const findingReference = object({
  ...reference, role: oneOf('source', 'contract').optional(),
  evidence: z.string().max(1000).refine(value => !hasSensitiveContent(value), 'Exclude sensitive evidence.'),
}).refine(value => value.end >= value.start && value.end - value.start <= 15, 'Cite an inclusive span of at most 16 lines.');
const detail = note(600).nullish();
const finding = object({
  title: note(140),
  classification: oneOf('confirmed-defect', 'probable-defect', 'conditional-risk', 'recommendation', 'informational', 'insufficient-evidence'),
  severity: oneOf('none', 'low', 'medium', 'high', 'critical'),
  category: oneOf('correctness', 'api', 'schema', 'error-handling', 'edge-case', 'resources', 'concurrency',
    'integrity', 'maintainability', 'security', 'testing', 'configuration', 'documentation'),
  confidence: oneOf('low', 'medium', 'high'), remediation: note(600), references: list(findingReference, 4, 1),
  preconditions: detail, assumptions: detail, technicalImpact: detail, businessImpact: detail, reachability: detail,
  trustBoundary: detail, contractId: taskId.optional(), status: oneOf('open', 'resolved').optional(),
});
const findings = list(finding, 16);
export const audit = object({ taskId: taskId.optional(), findings });
export const qualityRead = object({ taskId });
export const qualityInspect = object({ action: oneOf('list', 'show', 'checks'), taskId: taskId.optional() })
  .refine(value => (value.action === 'show') === (value.taskId !== undefined), 'Use a task ID only for show.');
const check = oneOf('javascript-syntax', 'python-syntax', 'project-tests', 'project-lint', 'dependencies', 'visual-browser');
const checks = list(check, 6).optional();
const specification = object({
  title: note(120), requireReview: z.boolean().optional(), checks,
  inScope: list(path, 32).optional(), outOfScope: list(path, 32).optional(),
  items: list(object({
    id: taskId, kind: oneOf('requirement', 'constraint', 'acceptance', 'contract', 'blocker'),
    origin: oneOf('user', 'agent', 'source'), text: note(600),
    status: oneOf('open', 'implemented', 'verified', 'blocked', 'superseded').optional(), checks,
  }), 40, 1),
});

export const qualityWrite = object({ taskId, confirm, change: z.discriminatedUnion('action', [
  object({ action: z.literal('init'), spec: specification }),
  object({ action: z.literal('revise'), spec: specification }),
  object({ action: z.literal('save-findings'), findings }),
  object({ action: z.literal('record-review'), kind: oneOf('independent', 'self'),
    result: oneOf('clear', 'issues', 'unverified'), provenance: note(200), summary: note(600) }),
  object({ action: z.literal('verify'), check, status: oneOf('unverified', 'blocked', 'not-applicable').optional(),
    reason: note(600).optional() }).refine(value => value.status === undefined ?
    ['javascript-syntax', 'python-syntax'].includes(value.check) && value.reason === undefined :
    value.reason !== undefined, 'Manual verify dispositions require status and reason; automated checks support syntax only.'),
  object({ action: z.literal('delete') }),
]) });

export const taskRead = object({ action: oneOf('list', 'show', 'resume'), taskId: taskId.optional() })
  .refine(value => (value.action === 'list') === (value.taskId === undefined), 'Use a task ID for show or resume.');
const requirements = list(object({
  text: note(360), origin: oneOf('user', 'agent'), superseded: z.boolean().optional(),
}), 16, 1);
const steps = list(object({
  id: taskId, text: note(300), needs: list(taskId, 8), status: oneOf('pending', 'active', 'done', 'blocked'),
}), 12);
const decision = object({
  choice: note(220), alternatives: list(note(200), 4, 1), evidence: note(350), tradeoffs: note(250),
  assumptions: list(note(180), 4), risks: list(note(180), 4).optional(), origin: oneOf('user', 'agent'),
});
export const taskWrite = object({ taskId, confirm, change: z.discriminatedUnion('action', [
  object({ action: z.literal('start'), title: note(120), requirements, steps }),
  object({ action: z.literal('update'), revision, requirements: requirements.optional(), steps: steps.optional(),
    artifacts: list(path, 8).optional(), decision: decision.optional(), blocker: note(300).nullable().optional() }),
  object({ action: z.literal('delete'), revision }),
]) });
export const artifacts = object({ paths: list(path, 8, 1) });
