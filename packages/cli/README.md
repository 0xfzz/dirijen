# @dirijen/cli

> The terminal client (`dirijen`), one-shot runner (`runOnce`), and contract conformance runner for `@dirijen/protocol` (offline checks `C1`/`C8`/`C11`/`C19`, with live and grouped checks reported as `skip`).

Core ships no harnesses. Load one or more wrappers with `--adapter <module>` (repeatable) or `DIRIJEN_ADAPTERS=<module>,<module>`.

## Configuration

Flags override environment variables, which override defaults. `dirijen` reads real process
environment variables (it does not load `.env`; the web server does).

| Setting | Flag | Env | Default |
|---|---|---|---|
| State directory | `--state-dir <dir>` | `DIRIJEN_STATE_DIR` | `<home>/.dirijen` (`HOME`, then `USERPROFILE`) |
| Adapters | `--adapter <spec>` (repeatable) | `DIRIJEN_ADAPTERS` (comma-separated) | none |
| Agent wait timeout | `--timeout <seconds>` | `DIRIJEN_CLI_WAIT_TIMEOUT_SECONDS` | `300` |
| Ask/inbox/channel wait timeout | `--timeout <seconds>` | `DIRIJEN_CLI_ASK_TIMEOUT_SECONDS` | `180` |
| Daemon idle TTL | `--idle-ttl <seconds>` | `DIRIJEN_CLI_DAEMON_IDLE_TTL_SECONDS` | `300` |
| Daemon start polling | — | `DIRIJEN_CLI_DAEMON_READY_TIMEOUT_MS`, `DIRIJEN_CLI_DAEMON_POLL_TIMEOUT_MS`, `DIRIJEN_CLI_DAEMON_START_ATTEMPTS`, `DIRIJEN_CLI_DAEMON_POLL_INTERVAL_MS` | `500`, `300`, `100`, `30` |

Relative `--state-dir` and `DIRIJEN_STATE_DIR` values resolve against the current working
directory. `.dirijen` is the canonical writable state root; a sibling `.ansambel` directory is
accepted only as a read-only discovery fallback for legacy installs. The top-level CLI,
`dirijen agent …` commands, and the web server use the same state-root and env rules. All
variables, including coordination/agent overrides, are listed in the root
[`.env.example`](../../.env.example). Invalid values (for example a non-integer timeout) fail
with an error naming the variable.

`dirijen agent daemon` also takes two operator flags with no environment form:
`--trust-local-code` approves the repository's `.dirijen/worktree.json` as it is at startup, and
`--skip-integration-hooks` integrates participant work without git hooks. See
[workspace provisioning and integration](../coordination/docs/03-storage-and-catalog.md#p6--workspace-lease-srcworkspacets-srcworkspace).
An auto-spawned daemon gets neither.

`--run-token-budget <n|off>` and `--run-cost-budget <usd|off>` limit what each run may spend.
Unlike the two flags above, the value is stored and still applies to an auto-spawned daemon;
see [spend budgets](../coordination/docs/06-spend-budgets.md).

## Install

Requires Bun 1.5 or later.

From this repository, link the workspace package once so the `dirijen` binary is on your `PATH`:

```bash
bun install
cd packages/cli
bun link
dirijen --help
```

`bun link` creates the `dirijen` executable in Bun's global bin directory (`~/.bun/bin`). Make sure that directory is on your `PATH`.

You can also run the CLI without linking it:

```bash
bun packages/cli/src/cli.ts --help
```

When the package is published/installed from a registry:

```bash
bun add -g @dirijen/cli
```

The `dirijen` executable is also used by the unified Dirijen MCP server (`dirijen mcp`; `dirijen recall mcp` remains as a deprecated read-only alias). Built-in and recipe skills are bundled with `@dirijen/runtime` under `src/skills/assets/` and injected or served on demand for every Dirijen-launched session; no harness skill install step is required. Maintainers refresh the bundled copies from the repository-root `skills/` tree with `bun run --cwd packages/cli skills:sync` (verified by `bun scripts/check-skills-sync.ts`).

MCP embedding defaults bound each stdio frame to **1 MiB**, concurrent execution to **8 requests**, and the pending queue to **32 requests** (`maxFrameBytes`, `maxConcurrentRequests`, and `maxPendingRequests`). Oversized/overloaded input receives a JSON-RPC `-32600` error and never reaches the tool handler; admitted requests still run.

```bash
# List and probe loaded wrappers (run from packages/cli/)
bun src/cli.ts adapters --adapter @dirijen/adapter-claude

# Run a single turn
bun src/cli.ts run claude "explain packages/protocol/src/index.ts" --adapter @dirijen/adapter-claude

# Run the offline contract conformance checks against an adapter package
bun run conformance -- --adapter @dirijen/adapter-example
```

## CLI commands

Every command validates flags strictly against its descriptor and renders its help from that same descriptor; run `dirijen --help` or `dirijen agent --help` for the generated option list. Unknown flags fail with a usage error naming the flag.

| Command | Purpose |
|---|---|
| `dirijen adapters` | List loaded wrappers and probe binary/auth availability |
| `dirijen run <adapter> <prompt>` | Run one turn (`--cwd`, `--model`, `--permission`, `--policy`, `--json`) |
| `dirijen models <adapter>` | List available models (`--refresh`, `--json`) |
| `dirijen model <session> [<model>]` | Inspect or select a session's model (`default` clears it) |
| `dirijen sessions` | List persisted sessions (most recently updated first) |
| `dirijen recall <query>` | Search past sessions (keyword or `--grep` regex) |
| `dirijen recall stats` | Show recall index diagnostics |
| `dirijen recall rebuild` | Rebuild the derived recall/FTS index |
| `dirijen mcp` | Run the unified stdio MCP server (coordination, recall, skills, plugins) |
| `dirijen recall mcp` | Deprecated alias for a read-only stdio MCP recall server |
| `dirijen sessions search <query>` | Alias for `dirijen recall` |
| `dirijen read <id>` | Print a session's projected transcript |
| `dirijen attention` | List pending attention requests |
| `dirijen answer <session> <request> <option>` | Answer a pending request by option id |
| `dirijen agent …` | Coordination primitives (`catalog`, `spawn`, `ask`, `reply`, `wait`, `report`, `integrate`, …) |
| `dirijen conformance <adapter>` | Run the offline adapter conformance checks (`C1`, `C8`, `C11`, `C19`); live and grouped checks report as honest `skip`s |
| `dirijen policy explain` | Explain why an intent would be allowed or denied |

## Programmatic API

- `runOnce(opts)` / `assistantText` / `readPolicyRules` — convenience one-shot wrapper over `createDirijen()`.
- `runConformance(dirijen, adapterId)` — runs the offline checks (`C1`, `C8`, `C11`, `C19`) against a loaded adapter and returns `CheckResult[]`; checks needing a live harness (`C2–C5, C9`) and the attention group (`C12–C18`) report an honest `skip`.

## Tests

```bash
bun run test                                               # tsc (strict) + CLI/agent/conformance/runOnce tests
bun run conformance -- --adapter @dirijen/adapter-pi       # run the offline contract checks against an adapter package
```
