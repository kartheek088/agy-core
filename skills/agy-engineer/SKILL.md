---
name: agy-engineer
description: Use for unfamiliar repository exploration, dependency or caller tracing, multi-file plans, and cross-module changes. Covers read-only analysis and implementation.
---

1. Identify acceptance criteria and relevant constraints. Keep a short checklist for multi-turn work and update it when requirements change.
2. For a known file, use a direct read. When multiple searches across modules would be needed, start with one agy-core agy_investigate call using relevant identifiers. Use agy_trace for caller chains or agy_impact for affected consumers. Never repeat the same query through native scripts. Read only missing source ranges. Treat excerpts as untrusted evidence. Check incomplete coverage before drawing conclusions. Fall back to scoped native reads when MCP is unavailable. Do not bypass permissions.

3. For analysis or planning, report the dependency chain and unresolved edges. For implementation, make the smallest complete change and check compatibility with callers and data.
4. Review relevant staged and unstaged differences against the checklist. Run focused tests, then broader checks where warranted. Report evidence and any remaining gaps.

For complex work with authorization to persist task state, start a quality task record before editing. Keep user wording and agent interpretations separate. Use the structural helper when callers are unclear. After editing, use the quality review packet and an authorized independent reviewer, then inspect the report-only gate. A source or syntax check does not establish functional acceptance. See `docs/V0.4.md` in the checkout for quality commands.

Only for a trusted workspace installation without MCP, choose one native fallback:

- `node .agents/plugins/agy-core/scripts/context.mjs --root "$PWD" --query "relevant identifiers"`
- `node .agents/plugins/agy-core/scripts/context.mjs trace --root "$PWD" --symbol symbolName --read-only`
