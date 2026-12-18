# AGY-Core

**AGY-Core** (`v0.10.0-mcp.preview.2`) is a security-hardened local engineering toolkit that packages an **Antigravity (`v0.10.0`) native plugin** and a **local stdio Model Context Protocol (MCP) server preview** sharing the same Node.js analysis, workflow, and state engines.

It gives AI coding agents bounded, descriptor-pinned codebase retrieval, static dependency graphs, centrality-ranked repo maps, workflow routing, revisioned task checkpoints, and evidence-backed quality gates—without sending telemetry, opening network listeners, or executing untrusted repository code.

## One-command installer

Run from a trusted Git project on non-root Linux with Git, Node 22.13+, npm and Antigravity CLI available:

```sh
npx --yes git+https://github.com/kartheek088/agy-core.git install
```

Install once, then launch `agy` in a trusted Git project or subdirectory. The user-wide read-only MCP registration uses `--auto`. Each server process resolves the nearest standalone Git checkout from its launch directory once. Concurrent sessions do not rewrite the registration. Outside Git, only idle health is exposed. Restart AGY after installing. Existing users can run `~/.local/bin/agy-core update` to migrate from a managed fixed root.

The [npm installer](npm/) is a separate package. After its first public release, the equivalent command is `npx agy-core install`. Maintainers publish from a clean checkout with `npm publish ./npm --access public --tag latest` after reviewing the packed files and pinned revision. The repository root stays private on npm.

### v0.10.0 verification and comparison

With trusted prefetch enabled, supported editor tools get local syntax checks on bounded JS, JSX, TS, TSX and JSON edits. The plugin appends warnings for unresolved explicit relative imports, unfiltered deleteMany calls, ignored mail results and possible sensitive logs. These are review hints. Shell edits, unsupported syntax and files omitted by policy may receive no checks. No application code is executed.
The hook recognizes common workflows such as checkout and login and reuses identical excerpts across turns when the conversation and workspace match. A private file at ~/.agy-core-context-v1 holds up to 64 hashed entries with timestamps and step numbers. Entries expire for reuse after 15 minutes.

`agy-core history` includes decoded tool coverage, completed AGY-Core call records and separate injection markers when available. Absence of a marker cannot establish inactivity.
For the optional 30-request comparison, read the [benchmark instructions](BENCHMARKS.md#development-comparison-for-v0100) first. It temporarily changes the active profile.

### Local session history

Use `agy-core history --project=agentictt` for an exact workspace relative to home, or `agy-core history --projects` to group all saved workspaces. Groups use exact paths and display folder names and session prefixes. Missing or mixed workspaces are excluded. Only sessions with a known total contribute to recordedTokens. Workspace membership cannot establish which plugins were enabled.

Run `agy-core history` for the most recently modified conversation, `agy-core history 10ad60b3` for a unique ID prefix or `agy-core history --all` for one JSON line per conversation. Requires Python 3 with sqlite3. This reads local AGY conversation databases on demand without launching Gemini or exporting conversation text. Output includes session IDs.

The experimental decoder uses the protobuf layout from CLI 1.5.27. Validate against a known stream-json result after CLI upgrades. `sessionTokens` sums recorded input and output once across a fully covered source. Thinking and cache counters are separate. Generation and response-step counts are alternative views. Missing coverage in both or conflicting complete totals leave the session total null. `observedTokens` covers only rows recording both counters. Temperature includes only explicit values in saved completion settings. Omitted fields are unknown.

Coverage is relative to saved rows. Compaction, separately stored subagents, retries or live writes can affect historical coverage. These counts measure recorded usage. Measuring savings requires a matched baseline.

### Automatic routing

The native plugin includes a [PreInvocation hook](https://antigravity.google/docs/hooks/). It checks the first model invocation for cross-module or caller questions and can add a short, fixed tool suggestion. It skips explicit MCP instructions, disabled or fixed registrations, unsupported projects and ambiguous multiple workspaces. It never copies prompt text into that suggestion, stores prompts, invokes an extra model or changes permissions. The model chooses the tools. An enabled hook is not proof of invocation or savings. Use direct reads for small tasks.

### Optional source prefetch

Run `agy-core prefetch-on` once for your user account, then launch `agy` normally in trusted standalone Git projects. This setting is off by default. Disable it with `agy-core prefetch-off` or launch a session with `AGY_CORE_NO_PREFETCH=1 agy`. It applies across projects and does not maintain a trust list. Leave it disabled if your projects may contain material you cannot share with the model.

For first-invocation cross-module or caller questions, the native hook uses the local read-only index and import graph to rank tracked code. It can attach up to seven excerpts (3,200 bytes of JSON, 2,400 for caller tracing) as labeled user-message data. Source is never interpolated into a system instruction. AGY can retain these excerpts in conversation history. Files differing from the index, ignored paths and known sensitive patterns are skipped. Filtering is heuristic and cannot catch all secrets, prompt injections or natural-language scope restrictions. Use the session override where scope matters. The stored marker `~/.agy-core-prefetch` contains only the preference.

Simple requests skip prefetch. Missing evidence, unsupported projects and timeouts fall back to standard routing or native reads. Results can be partial or stale. Inspect current source before editing. This native path does not require Gemini to call the MCP server.

## Quick start for Antigravity CLI

Use a non-root Linux account with Node 22.13+, npm, Git and AGY on PATH. Keep the trusted checkout in place. If you already cloned AGY-Core, run the install command from that checkout.

```sh
git clone https://github.com/kartheek088/agy-core.git "$HOME/agy-core"
node "$HOME/agy-core/cli.mjs" install
export PATH="$HOME/.local/bin:$PATH"
cd /path/to/your/git-project
agy-core doctor
```

Installation and updates automatically check plugin discovery, MCP health and tool availability in a disposable Git project outside the managed checkout. Start a fresh `agy` session in each trusted standalone Git project. No per-project registration is needed. Project detection happens at server startup, so changing directories inside a running session does not switch roots. Linked worktrees, repositories without an index and non-Git folders stay idle. The model decides when to invoke tools. A healthy registration does not guarantee use or lower token consumption.

| Command | Effect |
| --- | --- |
| `agy-core install` | Refreshes locked dependencies with lifecycle scripts disabled, installs the native plugin and links the CLI in ~/.local/bin. |
| `agy-core connect [path]` | With no argument, restores automatic discovery. An explicit path opts into a fixed, user-wide project. |
| `agy-core status` | Shows the native plugin and configured project without starting MCP. |
| `agy-core doctor` | Checks plugin discovery and the default profile, then starts a separate stdio client and calls agy_health. |
| `agy-core update` | Fast-forwards a clean main checkout from origin and reruns installation. Restart AGY afterward. |
| `agy-core uninstall` | Removes the user-wide plugin, managed MCP entry and CLI link. Keeps the checkout, dependencies and project state. |

Automatic selection depends on the host passing its working directory to the MCP process. Start a new AGY session when changing projects. Hosts that launch servers elsewhere should use an explicit root. Run `connect` without a path after changing Node executables. For isolated workspace configuration or custom server options, use the [manual setup](mcp/INSTALL.md) instead. The CLI expects the default ~/.gemini/config/mcp_config.json profile. Install and update can access npm and Git remotes. No npm package publication is required.

## Table of Contents

- [Project Overview](#project-overview)
- [Features](#features)
- [Technology Stack](#technology-stack)
- [Prerequisites](#prerequisites)
- [Installation and Setup](#installation-and-setup)
  - [1. Clone and Test (Development / MCP)](#1-clone-and-test-development--mcp)
  - [2. User-Wide Native Plugin Install](#2-user-wide-native-plugin-install)
  - [3. Workspace-Local Plugin Lifecycle](#3-workspace-local-plugin-lifecycle)
  - [Workspace installation](#workspace-installation)
  - [Removal](#removal)
- [Configuration](#configuration)
  - [Environment Variables](#environment-variables)
  - [MCP Client Configuration](#mcp-client-configuration)
  - [Enabling Optional State Writes](#enabling-optional-state-writes)
- [Usage](#usage)
  - [Native Antigravity Skills](#native-antigravity-skills)
  - [CLI Helpers](#cli-helpers)
- [Project Architecture](#project-architecture)
- [MCP Tool Reference](#mcp-tool-reference)
- [Development Guide](#development-guide)
- [Security & Trust Boundaries](#security--trust-boundaries)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [Roadmap, Limitations & License](#roadmap-limitations--license)

---

## Project Overview

AI coding agents frequently struggle with three problems on real repositories:
1. **Context exhaustion & blind exploration:** Reading whole files wastes tokens, while naive `grep` misses import chains and tests.
2. **Untrusted-repository hazards:** Symlink escapes, `.env`/credential leaks, and repository-defined configs/hooks can compromise or mislead an agent.
3. **Unverified completion claims:** Agents often stop after syntax edits without tracking original user requirements, scope drift, or stale checks.

**Target audience:** Engineering teams and individual developers using **Antigravity CLI/IDE**, **Claude Code**, or **Codex CLI** on Linux who want deterministic, auditable local context and quality workflows.

---

## Features

### Stable / Implemented
* **Descriptor-Pinned Git Inventory (`scripts/repository.mjs`):** Opens files relative to `/proc/self/fd/<inode>` with `O_NOFOLLOW`, evaluates `.gitignore` in an isolated temporary Git index, and filters sensitive filenames and credential patterns.
* **Structural Indexing & Retrieval (`scripts/index.mjs`, `scripts/graph.mjs`, `scripts/intelligence.mjs`):**
  * Static AST parsing for JavaScript/TypeScript (bundled Babel parser) and Python (`python3` `ast`), plus Bloom-filter lexical fallback for other languages.
  * Dependency graph with relative, barrel (`.`, `..`), `tsconfig.json`/`jsconfig.json` path-alias, and `package.json` `#` subpath-import resolution.
  * Subtree/monorepo `scope` filtering applied prior to inventory caps (`2,500` paths / `300` files).
  * Centrality-ranked budgeted **Repo Map** (`agy_map` / `context.mjs map`).
  * Multi-operation **Batching** (`agy_batch` / `context.mjs batch`) sharing one index/graph across up to 8 operations with deduplicated `excerpts` and `edges`.
* **Evidence-Backed Quality & Task State (`scripts/quality.mjs`, `scripts/task.mjs`, `scripts/memory.mjs`):**
  * Atomic, checksummed, `0700`-isolated project state (`memory.json`, `tasks.json`, `quality.json`, `cache.json`) with optimistic revision checks and file locks.
  * Exact line-range `audit` claim validation, baseline diff `review`, completion `gate`, and non-executing `javascript-syntax` / `python-syntax` verification.
* **Advisory Routing & Recovery (`scripts/route.mjs`):** Fast, Balanced, Deep, and Cowork policy previews, permission profiles, and bounded retry advice.
* **Native Antigravity Plugin (`plugin.json`, `rules/`, `skills/`, `agents/`):** 12 task-specific skills, 1 concise permanent rule (`rules/AGENTS.md`), 1 read-only independent reviewer subagent (`agents/agy-independent-reviewer.md`), and safe install/update/rollback tooling (`scripts/plugin.mjs`).
* **Local Stdio MCP Server (`mcp/server.mjs`, `mcp/tools.mjs`):** 17 read-only tools enabled by default and 3 opt-in write tools, supporting modern (`2026-07-28`) and legacy (`2024-11-05` through `2025-11-25`) MCP protocol negotiation.

### Experimental / Partial
* **Isolated Visual Browser Fallback (`scripts/visual/chrome.mjs`):** Launches headless Chrome/Chromium inside Bubblewrap (`bwrap`) PID/user/IPC/network namespaces over inherited CDP pipes. Blocked in environments that restrict unprivileged user namespaces; native Antigravity browser workflows are preferred where available.
* **Optional External Linters (`scripts/quality/verify.mjs`):** `availability()` detects `python3`, `eslint`, `tsc`, `ruff`, `pyright`, `opengrep`, `gitleaks`, and `osv-scanner`, but only `javascript-syntax` and `python-syntax` execute inside AGY-Core; other checks record manual dispositions (`unverified`, `blocked`, `not-applicable`).

---

## Technology Stack

* **Runtime & Language:** Node.js `>=22` (ES modules `.mjs`, CommonJS `.cjs` for the bundled Babel parser), Python `3.11+` (`scripts/parsers/python.py`).
* **MCP & Validation Dependencies ([package.json](package.json)):**
  * `@modelcontextprotocol/server` `2.5.0`
  * `zod` `4.6.7`
  * `@modelcontextprotocol/client` `2.5.0` (devDependency for stdio integration tests)
* **Storage:** Atomic, checksum-verified JSON files under `XDG_STATE_HOME` / `~/.local/state/agy-core/<project-hash>/` (no external database required).
* **System Tooling:** Git, `ripgrep` (`rg`, optional; falls back to Node scan), GNU `mv` (for `plugin.mjs`), Bubblewrap `/usr/bin/bwrap` + `/usr/bin/prlimit` (optional, experimental visual fallback only).

---

## Prerequisites

* **OS:** Non-root **Linux with `procfs`** (`/proc/self/fd`). Windows, macOS, and `root` (`uid === 0`) are rejected at startup.
* **Node.js:** `>=22` (`22.13+` recommended; tested on `26.13.0` per [mcp/INSTALL.md](mcp/INSTALL.md)).
* **Git:** Standalone `.git` directory with an intact SHA-1 or SHA-256 index (nested repos, linked worktrees, sparse/split indexes, and `index.skipHash` are unsupported).
* **Python:** `3.11+` (`python3`) for Python AST parsing and the test suite.
* **Antigravity CLI (`agy`):** Required only for native plugin installation and `agy plugin validate --strict`.

---

## Installation and Setup

### 1. Clone and Test (Development / MCP)

> **Plugin-only mode:** If you only want the native Antigravity plugin (`scripts/plugin.mjs`), `npm ci` is not required.

```sh
git clone https://github.com/kartheek088/agy-core.git
cd agy-core
npm ci --ignore-scripts
npm test
```

### 2. User-Wide Native Plugin Install

Installs or updates `agy-core` for the current user's Antigravity profile after strict validation in a disposable home directory:

```sh
node scripts/plugin.mjs global-install
```

Remove with:

```sh
agy plugin uninstall agy-core
```

See [User-wide lifecycle](docs/V0.9.md#user-wide-lifecycle).

### 3. Workspace-Local Plugin Lifecycle

From the reviewed `agy-core` checkout, target a canonical absolute workspace path (`realpath -e`):

```sh
node scripts/plugin.mjs install --root /absolute/path/to/workspace
node scripts/plugin.mjs health --root /absolute/path/to/workspace
node scripts/plugin.mjs update --root /absolute/path/to/workspace
node scripts/plugin.mjs rollback --root /absolute/path/to/workspace --backup backup-ABC123
node scripts/plugin.mjs remove --root /absolute/path/to/workspace
```

See [Workspace-local lifecycle](docs/V0.9.md#workspace-local-lifecycle).

### Workspace installation

Manual workspace installation into `.agents/plugins/agy-core` (rejects symlinks and existing destinations, validates a staged copy, then moves it atomically):

```sh
project=/absolute/path/to/project
(
  set -eu
  [ "$project" != / ]
  [ "$(realpath -e -- "$project")" = "$project" ]
  parent="$project/.agents/plugins"
  for dir in "$project/.agents" "$parent"; do
    [ ! -L "$dir" ]
    if [ ! -d "$dir" ]; then mkdir -- "$dir"; fi
  done
  plugin="$parent/agy-core"
  [ ! -e "$plugin" ]
  [ ! -L "$plugin" ]
  stage=$(mktemp -d -- "$project/.agy-core-stage.XXXXXXXX")
  trap 'rm -r -- "$stage"' EXIT
  mkdir -- "$stage/bundle" "$stage/home"
  cp -R -- plugin.json hooks.json rules skills scripts agents "$stage/bundle/"
  env -i HOME="$stage/home" PATH="$PATH" agy plugin validate --strict "$stage/bundle"
  mv -T -n -- "$stage/bundle" "$plugin"
  [ ! -e "$stage/bundle" ]
)
```

### Removal

Move a workspace-installed bundle to a private backup outside `.agents/plugins`:

```sh
project=/absolute/path/to/project
(
  set -eu
  [ "$project" != / ]
  [ "$(realpath -e -- "$project")" = "$project" ]
  plugin="$project/.agents/plugins/agy-core"
  [ -d "$plugin" ]
  [ "$(realpath -e -- "$plugin")" = "$plugin" ]
  backup=$(mktemp -d -- "$project/.agy-core-removed.XXXXXXXX")
  mv -T -- "$plugin" "$backup/agy-core"
  printf 'Removed from discovery. Backup: %s\n' "$backup/agy-core"
)
```

---

## Configuration

### Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `XDG_STATE_HOME` | No | `~/.local/state` | Must be an absolute path outside the target repository. Overridden by `--state-dir` in `mcp/server.mjs`. |
| `TMPDIR` | No | System `/tmp` | Must be an absolute canonical directory outside the target repository; used for bounded Git scratch and visual captures. |
| `PATH` | Yes | `/usr/bin:/bin` (MCP) | Used to locate `git`, `python3`, `rg`, and `agy`. Note that `mcp/server.mjs` resets `PATH` to `/usr/bin:/bin` at startup. |

### MCP Client Configuration

Each MCP server process binds to one canonical project root (`--root /absolute/path/to/project`). Replace the three placeholder paths in the client template:

* **Antigravity CLI / IDE:** [mcp/examples/antigravity.json](mcp/examples/antigravity.json) → merge into `<project>/.agents/mcp_config.json`, `~/.gemini/config/mcp_config.json`, or **MCP Servers → Manage MCP Servers → View raw config**.
* **Claude Code:** [mcp/examples/claude-code.json](mcp/examples/claude-code.json) → `<project>/.mcp.json`.
* **Codex CLI:** [mcp/examples/codex.toml](mcp/examples/codex.toml) → `~/.codex/config.toml` or `<project>/.codex/config.toml`.

Example ([mcp/examples/antigravity.json](mcp/examples/antigravity.json)):

```json
{
  "mcpServers": {
    "agy-core": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/agy-core/mcp/server.mjs", "--root", "/absolute/path/to/project"]
    }
  }
}
```

### Enabling Optional State Writes

Create a private `0700` directory outside the project and pass both `--state-dir` and `--allow-state-writes` to `mcp/server.mjs`. Every write tool call also requires `confirm: true` ([mcp/INSTALL.md](mcp/INSTALL.md)).

```sh
install -d -m 700 ~/.local/state/agy-core-preview
```

---

## Usage

### Native Antigravity Skills

Start a new Antigravity session in the target workspace and run `/agy-customizations` or `/skills` to confirm discovery.

| Skill | Quick-start prompt |
| --- | --- |
| `agy-engineer` | `Use agy-engineer to add pagination to the orders endpoint while preserving existing callers.` |
| `agy-debug` | `Use agy-debug to reproduce why zero-quantity orders show a charge and add a regression test.` |
| `agy-audit` | `Use agy-audit for a read-only review of document authorization and input validation.` |
| `agy-ui` | `Use agy-ui to make the dashboard responsive and verify it at 375 px and 1024 px.` |
| `agy-visual-audit` | `Audit the dashboard for responsive clipping, inaccessible controls and runtime errors. Cite the rendered evidence.` |
| `agy-creative` | `Create and inspect a 3:4 poster through the native image-generator subagent.` |
| `agy-game` | `Build a small browser game and verify the controls, goal and restart behavior.` |
| `agy-motion` | `Add a status transition and verify the reduced-motion behavior.` |
| `agy-cowork` | `Compare three approved proposals and deliver a cited recommendation with recoverable checkpoints.` |
| `agy-ai` | `Add source-grounded retrieval with bounded tool authorization and an explicit no-answer result.` |
| `agy-fullstack` | `Add a preference across UI, API and storage and verify the round trip.` |
| `agy-review` | `Use agy-review to compare the current diff with the request and report missing evidence.` |

### CLI Helpers

Run directly from this checkout (or from `.agents/plugins/agy-core/scripts/` after workspace installation):

```sh
# Lexical search (no persistent state)
node scripts/context.mjs --root /path/to/project --query "authentication middleware"

# Centrality-ranked repo map (read-only)
node scripts/context.mjs map --root /path/to/project --read-only

# Symbol trace scoped to specific monorepo packages
node scripts/context.mjs trace --root /path/to/project --scope packages/api,packages/shared --symbol countItems --read-only

# Multi-operation batch
node scripts/context.mjs batch --root /path/to/project --request '{"operations":[{"op":"map"},{"op":"changes"}]}'

# Task, quality, and routing helpers
node scripts/task.mjs list --root /path/to/project
node scripts/quality.mjs checks
node scripts/route.mjs profiles
```

---

## Project Architecture

```mermaid
flowchart LR
  Clients["Antigravity / Claude Code / Codex"] -->|stdio JSON-RPC| MCP["mcp/server.mjs + tools.mjs + schemas.mjs"]
  Plugin["Antigravity Native Plugin (rules/ + skills/ + agents/)"] --> Engines
  MCP --> Engines

  subgraph Engines["Shared Node.js Engines (scripts/)"]
    Repo["repository.mjs (procfs fd pinning, Git scratch, secret filters)"]
    Intel["index.mjs + graph.mjs + intelligence.mjs + batch.mjs"]
    State["state.mjs + memory.mjs + task.mjs"]
    Qual["quality.mjs + quality/* + route.mjs"]
    Vis["visual.mjs + visual/*"]
  end

  Repo --> Intel
  Repo --> Qual
  State --> Intel
  State --> Qual
```

| Path | Responsibility |
| --- | --- |
| `plugin.json`, `rules/`, `skills/`, `agents/` | Native plugin manifest, permanent engineering rule, 12 skills, and read-only reviewer subagent |
| `mcp/server.mjs`, `schemas.mjs`, `tools.mjs` | Stdio MCP server, root/state validation, Zod input schemas, and engine bindings |
| `scripts/repository.mjs` | Descriptor-anchored file reads (`/proc/self/fd`), Git index scratch isolation, credential filters |
| `scripts/index.mjs`, `graph.mjs`, `intelligence.mjs`, `batch.mjs`, `context.mjs` | AST/Bloom indexing, alias-aware import graph, PageRank repo map, trace/impact/lookup, and batching |
| `scripts/parsers/` | Isolated Babel JS/TS parser (`javascript.cjs`) and Python AST parser (`python.py`) |
| `scripts/state.mjs`, `memory.mjs`, `task.mjs` | Private atomic state store (`0700`/`0600`), project notes, task DAG checkpoints, and artifact inspection |
| `scripts/quality.mjs`, `scripts/quality/` | Evidence-checked audit, baseline diff review, completion gates, and fixed syntax verification |
| `scripts/route.mjs`, `plugin.mjs`, `visual.mjs` | Advisory routing/recovery, plugin lifecycle installer, and isolated visual capture/comparison |
| `tests/`, `benchmarks/` | `node:test` unit/integration/stdio suites and comparative benchmark harnesses |

See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for detailed limits and invariants.

---

## MCP Tool Reference

The MCP server exposes **17 read-only tools** by default and **3 write tools** when launched with `--state-dir` and `--allow-state-writes`. Full schemas and limits are documented in [mcp/TOOLS.md](mcp/TOOLS.md).

| Tool | Mode | Purpose |
| --- | --- | --- |
| `agy_investigate` | Read-only | Compact multi-feature source windows with explicit excerpt reuse |
| `agy_context` | Read-only | Ranked keyword/file search with bounded excerpts and optional `scope` |
| `agy_map` | Read-only | Dependency-centrality-ranked repo map (`scope`, `focus`, `bytes`, pagination) |
| `agy_trace` | Read-only | Symbol definitions, references, static dependencies, and candidate tests |
| `agy_impact` | Read-only | Likely affected consumers and tests for a tracked file or symbol |
| `agy_batch` | Read-only | Up to 8 operations (`overview`, `visual`, `map`, `lookup`, `trace`, `impact`, `tests`, `read`, `changes`, `memory`) |
| `agy_memory` | Read-only | List or fetch local project notes with staleness checks |
| `agy_route` | Read-only | Advisory workflow, permission profile, and skill suggestions |
| `agy_recovery` | Read-only | Bounded retry advice for failed steps |
| `agy_audit` | Read-only | Verify supplied findings against current source lines and evidence rules |
| `agy_quality` | Read-only | `list` or `show` quality tasks, or inspect `checks` tool availability |
| `agy_review` | Read-only | Compare saved quality baseline with current files, scope, and evidence |
| `agy_completion` | Read-only | Evaluate unfinished items, findings, review status, and check freshness |
| `agy_task` | Read-only | `list`, `show`, or `resume` task checkpoints and artifact freshness |
| `agy_artifacts` | Read-only | Inspect digests, container signatures, or text/JSON structure (1–8 paths) |
| `agy_permissions` | Read-only | Preview native permission profiles |
| `agy_health` | Read-only | Check root binding, Git inventory, state availability, and parser support |
| `agy_memory_write` | Opt-in write | `add`, `update`, `delete`, or `clear` project notes (`confirm: true`) |
| `agy_task_write` | Opt-in write | `start`, `update`, or `delete` revisioned task checkpoints (`confirm: true`) |
| `agy_quality_write` | Opt-in write | `init`, `revise`, `save-findings`, `record-review`, `verify`, or `delete` (`confirm: true`) |

---

## Development Guide

```sh
# Install dependencies (no lifecycle scripts)
npm ci --ignore-scripts

# Run full test suite
npm test

# Run only the MCP stdio integration suite
npm run test:mcp

# Run only visual workflow tests
npm run test:visual

# Run visual benchmark suite
npm run bench:visual

# Validate native plugin bundle directly (requires agy CLI)
agy plugin validate --strict .
```

There is no separate build step or configured repository linter script in `package.json`; all runtime modules are native ES/CommonJS JavaScript and Python scripts.

---

## Security & Trust Boundaries

* **Local repository analysis:** The retrieval engine never executes repository code, hooks, `tsconfig.json` `extends` outside the repo, or package scripts.
* **Symlink & path-traversal defense:** All repository and state reads pin directory descriptors via `/proc/self/fd` with `O_NOFOLLOW`, reject hard-linked files (`nlink !== 1`), and block cross-device mounts.
* **Untrusted data posture:** Returned code excerpts, notes, and diagnostics are untrusted repository data. Heuristic secret filters reduce—but cannot guarantee elimination of—credential exposure.
* **Deployment boundaries:** Treat MCP `--root` and `--state-dir` selections as operator-approved boundaries, and run untrusted repositories inside an OS sandbox or read-only snapshot.

See [SECURITY.md](SECURITY.md) for the complete threat model and reporting instructions.

---

## Troubleshooting

| Symptom | Cause | Resolution |
| --- | --- | --- |
| `Use non-root Linux with procfs and Node.js 22 or newer.` | Running as `root`, on macOS/Windows, or on Node `<22`. | Run as a non-root Linux user with Node.js `22.13+`. |
| `A readable, bounded index in a standalone .git directory is required.` | Target is not a Git repo, uses a linked worktree, or uses sparse/split/`skipHash` index. | Use a standalone Git checkout with a standard intact `.git/index`. |
| `An existing bundle requires update.` | Running `plugin.mjs install` when `.agents/plugins/agy-core` already exists. | Run `node scripts/plugin.mjs update --root /path/to/workspace`. |
| `State writes require operator approval at launch and confirm: true.` | Calling `*_write` MCP tools without launch flags or `confirm: true`. | Launch with `--state-dir <0700-dir> --allow-state-writes` and pass `confirm: true`. |
| `scoped inventory; paths outside scope excluded` or `index file limit` | Large repo hit `300`-file / `2,500`-path cap or `scope` is active. | Pass `scope: ["packages/target"]` (MCP) or `--scope packages/target` (CLI). |

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for full guidelines:
1. Work from a private clone on non-root Linux (`Node.js 22.13+`, `Python 3.11+`, `Git`).
2. Run `npm ci --ignore-scripts` and `npm test` before submitting changes.
3. Keep shared capabilities in `scripts/` engines so both CLI and MCP frontends reuse them.
4. Update [mcp/TOOLS.md](mcp/TOOLS.md), schemas in [mcp/schemas.mjs](mcp/schemas.mjs), and stdio regressions in [tests/mcp.test.mjs](tests/mcp.test.mjs) for MCP changes.
5. Run `agy plugin validate --strict .` for native plugin changes.

---

## Roadmap, Limitations & License

* **Roadmap:** See [ROADMAP.md](ROADMAP.md) and [CHANGELOG.md](CHANGELOG.md).
* **Known Limitations:** Linux-only (`procfs`); AST analysis covers JS/TS and Python only (other languages use lexical search); isolated Bubblewrap browser fallback requires unprivileged user namespaces; `package.json` is marked `"private": true` with no root `LICENSE` file (the bundled Babel parser carries [scripts/parsers/BABEL-LICENSE](scripts/parsers/BABEL-LICENSE)).
* **Historical Release Notes & Benchmarks:** [BENCHMARKS.md](BENCHMARKS.md) · [docs/RESEARCH.md](docs/RESEARCH.md) · [docs/V0.9.md](docs/V0.9.md) · [docs/PROGRESS.md](docs/PROGRESS.md)
