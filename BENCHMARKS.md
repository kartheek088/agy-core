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
