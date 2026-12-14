# MCP tool reference

Each process binds to the single project selected at launch. Tool arguments are JSON objects. Unknown fields are rejected. The SDK advertises schemas through tool discovery. Results include `structuredContent` and a JSON text copy for clients that consume text. A successful call returns `{ "ok": true, "data": ... }`. Adapter errors set `isError` with a short code and message. MCP protocol and schema errors can appear in the SDK's standard error format. Successful calls can return partial results, unavailable evidence or findings that require review.

| Read-only tool | Main inputs and result |
| --- | --- |
| `agy_investigate` | Up to ten search terms in `task`, optional `scope`, `bytes` (2000–16000, default 2000 plus 1000 per term up to 8000), `known` (up to 64 previously supplied IDs). Returns representative matching windows, one best match per term per file, skipping npm/yarn/pnpm lockfiles. Direct matches take priority. Remaining space can restore function bodies up to 2000 bytes. Contained matches share a window. Omit known IDs for full text. `unmatched` lists terms with no hit in scanned content. `unreturned` lists terms with hits left out of the response. Neither proves repository-wide absence. |
| `agy_context` | `query`, optional `file`, `scope`, `depth`, `expand`, `memory`, `limit`, `offset`. Ranks tracked source and returns excerpts and pagination. File-scoped lookups use lexical evidence and their own offset. |
| `agy_map` | Optional `scope`, `focus`, `limit`, `offset`, `bytes`. Ranks key modules, exports and routes by dependency centrality. Optional `bytes` (2,000–24,000) limits the serialized structured response. Continue with `nextOffset`. If one result cannot fit, increase the budget. |
| `agy_trace` | `symbol`, optional `scope`, `depth`, `expand`, `limit`, `offset`. Returns an exact symbol's definitions, references, static dependencies and candidate tests. |
| `agy_impact` | Exactly one `file` or `symbol`, plus optional `scope`, graph and page settings. Reports likely consumers and candidate tests. |
| `agy_batch` | `operations` with one to eight entries, each with `op`, plus optional `scope`. Supports `overview`, `visual`, `map`, `lookup`, `trace`, `impact`, `tests`, `read`, `changes` and `memory`. Optional `concurrency`, `bytes`, `timeoutMs`. Each operation has status and provenance. Evidence IDs are zero-based indexes into the shared `excerpts` and `edges` arrays. |
| `agy_memory` | Optional `id`, or `limit` and `offset`. Returns local notes with staleness and writer-supplied trust labels. |
| `agy_route` | `intent`, optional `files`, `depth`, `outputs`, `independent`, `knownPaths`, `risks` and `profile`. Returns workflow and verification suggestions. Skill names refer to native AGY workflows. |
| `agy_recovery` | `cause`, `retries`, `changed` and `idempotent`. Returns bounded retry advice. |
| `agy_audit` | `findings` with exact evidence ranges, optional quality `taskId`. Checks supplied claims against source and evidence requirements. Independent validation of reachability and business impact remains necessary. |
| `agy_quality` | `action` is `list`, `show` or `checks`. Provide `taskId` for `show`. Lists quality tasks, shows one baseline summary or reports available check tools. |
| `agy_review` | Quality `taskId`. Compares the saved baseline with the current fingerprint, changed paths, scope and recorded evidence. |
| `agy_completion` | Quality `taskId`. Evaluates unfinished requirements, findings, reviewer claims and check freshness. |
| `agy_task` | `action` is `list`, `show` or `resume`. Provide `taskId` for show and resume. Returns checkpoints, ready steps and artifact freshness. |
| `agy_artifacts` | One to eight project-relative `paths`. Returns digests and basic signatures or text/JSON structure. |
| `agy_permissions` | Empty request. Previews native permission profiles. The host enforces actual access. |
| `agy_health` | Empty request. Reports transport, Node, repository and project-state diagnostics and fixed parser availability. |

## Optional local state writes

Launch with both `--state-dir /canonical/private/state` and `--allow-state-writes` to discover these tools. Each call also requires `confirm: true`. Confirmation is a call argument within an operator-approved write-enabled session. Apply client approvals as appropriate.

| Tool | Actions in the `change` object |
| --- | --- |
| `agy_memory_write` | `add` and `update` accept a typed `record`. `update` and `delete` require an `id`. `clear` clears this project's notes. |
| `agy_task_write` | Top-level `taskId`. `start` takes a title, requirements and dependency steps. `update` takes the current `revision` and changed fields. `delete` takes the current revision. |
| `agy_quality_write` | Top-level `taskId`. `init` and `revise` take a typed `spec`. `save-findings` stores audited claims. `record-review` stores a provenance attestation. `verify` runs `javascript-syntax` or `python-syntax`, or records a manual `status` (`unverified`, `blocked`, `not-applicable`) and `reason` for any check. `delete` removes the quality record. |

For example, the following batch reuses a graph and compares the current worktree with the index.

```json
{
  "operations": [
    {"op":"trace","symbol":"countItems"},
    {"op":"changes","limit":8}
  ]
}
```

Limits include 16,000 bytes of validated arguments, a 64 KiB stdio input buffer, 32,000 bytes of structured result, a five-second cooperative engine budget, one active call per process, four parallel reads inside a batch, 96 KiB per source file and 4 MiB per artifact. Batch result budgets range from 3,000 to 24,000 bytes. Structural pages use at most 32 results, graph depth at most five and memory pages at most eight. Narrow a query or split large audit input when a limit is reached. Repository tests, linting, browser execution and native subagent invocation are outside the MCP tool surface.

A read-only server revalidates tracked paths, fingerprints and Git object IDs per call. It retains up to 300 summaries (4 MiB serialized) for the last index in process memory. It never persists this cache. Single-identifier agy_context calls default to depth zero. Request an explicit depth or expand for related files. Use agy_trace for dependency chains.
