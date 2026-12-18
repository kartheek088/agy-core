# Benchmarks

## Reproduce the local evidence

Run `npm test` for deterministic native and MCP coverage. These tests launch real stdio processes using the official SDK client and use disposable repositories. For the historical retrieval and evaluation harness, use the commands and fixtures in the [paired benchmark guide](docs/BENCHMARKS.md) and [v0.9 evaluation procedure](docs/V0.9-EVALUATION.md).

The harness verifies the SHA-256 digest of the checked-in v0.5.1 plugin fixture before extraction. Its five bundle components match the original checkpoint files. The fixture uses normalized archive metadata and contains no runtime data or local configuration.

```sh
node benchmarks/unified.mjs preflight
node benchmarks/unified.mjs measure
```

The tracked [historical results](benchmarks/results/) contain aggregate fixture evidence. The v0.9 comparison preflight prepared 20 matched task/arm records with zero model runs. Browser fallback evidence was blocked by the host namespace policy. The preview test run adds protocol and integration evidence, with live head-to-head results pending.

## Procedure for a future authorized comparison

1. Pick fixture IDs and freeze prompts, starting commits, evaluator vectors and success criteria. Keep hidden evaluation data outside candidate workspaces.
2. Pair stock and enhanced configurations within each client when measuring AGY-Core's contribution. Keep each pair on the same model, effort and permission settings. Record client, protocol, dependency and workspace versions.
3. Use approved accounts, a written per-run budget and an isolated evaluator. Run balanced cold and warm repeats. Record duplicate retrieval, tool calls, time, cost and verified requirements from available evidence.
4. Score source ranges, task completion and security boundaries with the same independent evaluator. Mark absent metrics unmeasured and preserve blocked results. Review browser evidence only on verified browser infrastructure.
5. Publish aggregate results and synthetic fixtures in the private repository. Keep session transcripts, credentials and local config outside source control.

See the original [scoring rubric and namespace requirements](docs/V0.9-EVALUATION.md#independent-assessment).

## CC retrieval comparison

Tested against kartheek088/cc at c436759ecab42225c8151174403f5cbe2a123092. Run `node benchmarks/cc-retrieval.mjs ../cc` with that clean checkout. For the baseline, install dependencies in a separate checkout at 4271b00 and run `node benchmarks/cc-retrieval.mjs ../cc ../before-cc/mcp/server.mjs --legacy`.

| Method | First round text bytes | Median ms | Direct term/file hits |
|---|---:|---:|---:|
| Previous context × 8 | 31,094 | 1,247 | 19/19 |
| Revised context × 8 | 18,870 | 108 | 19/19 |
| Investigate × 1 | 7,663 | 20 | 19/19 |

Three rounds per method in one process per method, including two warm rounds. Timing excludes startup. Bytes count one MCP text copy. Hits require a returned excerpt with the exact identifier in each file matched by git grep across src and supabase. All methods flagged incomplete scope or evidence. Direct hits say nothing about dependency coverage or generated code quality.

Separately, replaying a recorded health request and six batches grew from 72,902 to 75,897 bytes (+4.1%). Complete batch operations increased from 2 to 15 of 25 under revised line and EOF handling. The original session is private. Neither measurement estimates model tokens.

From the signed-in CC checkout, run `node ~/.local/share/agy-core/benchmarks/cc-live.mjs --live` for two quota-consuming requests on disposable snapshots. Compare natural and MCP-directed use, final token totals, eight factual checks and one generated transition table. Check mcpCalls before attributing results. Both runs have MCP available. This diagnostic cannot establish a disabled-plugin baseline, general coding quality or historical use.

## Paired CC coding pilot

Close other AGY sessions first. In the CC checkout, run `node ~/.local/share/agy-core/benchmarks/cc-pairs.mjs --pilot` for nine quota-consuming model requests or `--repeat` for 27. Requires agy-core enabled. The runner **temporarily disables agy-core across the active profile** for each control and restores it in a finally block. After interruption check `agy mcp list` and use `agy mcp enable agy-core` if needed. Other plugins stay unchanged.

Each round rotates mode order across three tasks on the same pinned snapshot. Off and natural get identical prompts. Directed adds an MCP preference. Count calls to confirm actual use. Compare final reported tokens across all attempts and matched successful tasks. A cheaper failed answer is not a win.

The scorer parses restricted JavaScript predicates, never executes arbitrary output, and compares 50 moderation, 40 response and 40 limit cases with migration 001. Solved requires every case for that task. Invalid syntax counts as unsolved. Four factual probes per task report incorrect and missing answers separately, indexed from one. Fewer wrong answers with more omissions can indicate abstention. These are narrow correctness checks, not project-wide quality or development cost. Repeated runs measure variability on the same tasks. New experiments cannot prove historical use.

## Mixed-project pilot

From the CC checkout use `node ~/.local/share/agy-core/benchmarks/multi-live.mjs --pilot`. Close other AGY sessions first. The same profile-wide toggle and recovery instructions above apply. Nine model requests cover the pinned CC limits task and two disposable synthetic projects (JavaScript shipping and Python billing) with stale alternatives. Each mode gets 118 predicate cases and 12 factual probes. The native plugin remains installed throughout. Compare natural against off for everyday use and directed against off for explicit tool use. This is a pilot with a single observation per task per mode. It cannot establish consistency, historical use, or general code quality.

### Reading the live diagnostics

Each live result separates read_file calls into project paths, AGY-Core tool schema paths and saved tool output. Unclassified paths remain in the overall count. Repeated requests mean identical read arguments, even when the file may have changed. Schema bytes are parsed from reported read sizes when available. Observed MCP bytes count the logged output fields only. Calls without output and tool durations are counted separately. None of these is a token estimate. The native routing hook can recommend a tool in natural mode, so compare with the disabled control before attributing a change to MCP.

### One-request routing diagnostic

After updating, run `node ~/.local/share/agy-core/benchmarks/route-probe.mjs --live` from any folder. This uses one signed-in request on a temporary shipping project. It leaves your MCP configuration unchanged. The model is asked for a diagnostic code if present. Only the hook generates that random code, which it appends to a routing suggestion during this experiment. The probe keeps a hash and classification flags in a private temporary directory and removes it on normal return or caught failure. AGY may keep its usual conversation history.

- `hook: unobserved` means there was no readable receipt. Possible reasons include a filtered environment variable or a hook that did not run.
- `hook: skipped` means the observed hook emitted no suggestion. Inspect the first-invocation flag and classification.
- `hook: suggestion-created` means the handler prepared a suggestion. A matching code in the reply gives evidence of delivery. A missing match remains inconclusive.
- `mcpCalls` lists completed AGY-Core tool steps independently. Delivery does not guarantee an invocation, and the diagnostic changes the prompt, so do not use its cost as a paired benchmark.

Live reports retain AGY's separate input, output, thinking, cache-read and total token fields. Missing counters are null. Use the reported total directly because categories may overlap.

### Small-project prefetch experiment

Run `node benchmarks/prefetch-pair.mjs` for a local check with no model calls. Add `--live` to run two signed-in requests in randomized order on disposable copies of the shipping fixture. Both retain the normal plugin and MCP configuration. The prefetch arm supplies all seven synthetic files, including stale alternatives, as data in the user prompt. A separate local MCP client obtains these through one read-only batch. It verifies the source text before either live request. No reference answers are supplied.

`localBatchCalls` counts benchmark-side retrieval separately from model-selected `mcpCalls`. Preflight time includes server startup and fixture setup. Model time excludes that preparation. Negative `tokenDelta` means fewer tokens with prefetch. Check `bothCorrect` before interpreting savings. One pair cannot establish consistent improvement, and this experiment does not enable automatic source injection in normal sessions.

### Native prefetch delivery pair

With native plugin 0.9.2 installed and source prefetch enabled, run `node ~/.local/share/agy-core/benchmarks/route-probe.mjs --pair`. This makes two authenticated shipping requests in random order. The baseline disables source prefetch for its own process. Both keep the same automatic MCP profile. The automatic arm uses the installed native hook, not source appended by the runner. The challenge travels in the same message as the source when present. The comparison requires matching challenges, zero baseline source bytes and positive automatic source bytes. A negative token delta favors automatic prefetch. Check correctness separately. A single pair cannot establish general savings. Earlier non-probe benchmark commands suppress the new native prefetch for comparability.

### Two-project prefetch check

From the CC checkout with prefetch enabled, run `node ~/.local/share/agy-core/benchmarks/route-probe.mjs --real`.
Four signed-in requests compare prefetch off and on in opposite orders across CC c436759 and AGY-Core f77ee83 source subsets. Both arms keep the plugin enabled.
Check verified delivery, passed/cases and wrong/missing facts before interpreting tokenDelta (automatic minus baseline). Compare cache counters too. These two Boolean coding exercises and eight facts per arm cannot establish general code quality, hallucination rates or consistent savings.

## Development comparison for v0.10.0

Close other AGY sessions and run `~/.local/bin/agy-core benchmark` with trusted prefetch enabled.
The runner reads twelve pinned source files from local Git history under ~/CareDent, ~/algodon-redesign-concept, ~/agentictt and ~/cc.
It preflights every snapshot before the first request. See `benchmarks/development.mjs` for paths and commits.
Only run this comparison when permitted to share those files with the signed-in Gemini account. Normal AGY history retention applies.

The runner temporarily disables the AGY-Core plugin and MCP registration profile-wide during each stock request. Other settings and integrations stay in place.
It checks both registrations, restores them in a finally block, rejects detected stock contamination, and refuses concurrent benchmark runs.
If killed abruptly, check for a running process before removing the empty ~/.agy-core-benchmark-lock directory and run
`agy plugin enable agy-core && agy mcp enable agy-core`.

Five source-based tasks cover OTP dispatch, cleanup scope, payment transitions, timetable collisions and dare permissions.
Each has three rounds with alternating order, new disposable workspaces, the same prompt, Gemini 4 Hydrogen Medium and medium effort.
The 30 requests use plan mode. Each generates a bounded JavaScript predicate plus four factual answers.
The grader interprets a restricted grammar against 282 cases per mode per round. It never runs generated JavaScript.
The benchmark does not edit a project or exercise the post-edit hook. These scores cover the selected conditions and claims only.
No full application, delivery provider or production database is tested.

Compare tokenReductionPct against 15, adoptionPct against 90, accuracyPointChange against 10 and wrongFactReductionPct against 30.
Adoption counts a returned receipt with source excerpts or an observed AGY-Core tool call. Receipt delivery alone cannot establish reliance.
Accuracy gives every task equal weight. Missing facts or zero stock errors leave relative error reduction unknown.
Inspect regressions and individual rows before accepting savings. Repeated runs of the same tasks are correlated. Cache state and temperature are uncontrolled.
