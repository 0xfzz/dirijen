# @dirijen/cli

> The terminal client (`dirijen`), one-shot runner (`runOnce`), and contract conformance battery (`C1`–`C18`) for `@dirijen/protocol`.

Core ships no harnesses. Load one or more wrappers with `--adapter <module>` (repeatable) or `DIRIJEN_ADAPTERS=<module>,<module>`.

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

The `dirijen` executable is also the command used by the built-in recall MCP server (`dirijen recall mcp`). Install or link the CLI before applying built-in harness tools from the web UI (**Settings → Tools**).

```bash
# List and probe loaded wrappers (run from packages/cli/)
bun src/cli.ts adapters --adapter @dirijen/adapter-claude

# Run a single turn
bun src/cli.ts run claude "explain packages/protocol/src/index.ts" --adapter @dirijen/adapter-claude

# Run the contract conformance suite against an adapter package
bun run conformance -- --adapter @dirijen/adapter-example
```

## CLI commands

| Command | Purpose |
|---|---|
| `dirijen adapters` | List loaded wrappers and probe binary/auth availability |
| `dirijen run <adapter> <prompt>` | Run one turn (`--cwd`, `--model`, `--permission`, `--policy`, `--json`) |
| `dirijen models <adapter>` | List available models (`--refresh`, `--json`) |
| `dirijen model <session> [<model>]` | Inspect or select a session's model (`default` clears it) |
| `dirijen sessions` | List persisted sessions (blocked sessions first) |
| `dirijen recall <query>` | Search past sessions (keyword or `--grep` regex) |
| `dirijen recall stats` | Show recall index diagnostics |
| `dirijen recall rebuild` | Rebuild the derived recall/FTS index |
| `dirijen recall mcp` | Run a read-only stdio MCP recall server |
| `dirijen sessions search <query>` | Alias for `dirijen recall` |
| `dirijen read <id>` | Print a session's projected transcript |
| `dirijen skills install` | Install the built-in skills into `.agents/skills/` (`--global`, `--json`) |
| `dirijen attention` | List pending attention requests |
| `dirijen answer <id> <req> <option>` | Answer a pending request by option id |
| `dirijen agent …` | Coordination primitives (`catalog`, `spawn`, `ask`, `reply`, `wait`, `report`, `integrate`, …) |
| `dirijen conformance <adapter>` | Run the cross-adapter contract conformance suite (`C1`–`C18`) |
| `dirijen policy explain` | Explain why an intent would be allowed or denied |

## Programmatic API

- `runOnce(opts)` / `assistantText` / `readPolicyRules` — convenience one-shot wrapper over `createDirijen()`.
- `runConformance(adapter)` — runs contract checks (`C1`–`C18`) against any `AgentAdapter`.

## Tests

```bash
bun run test                                               # tsc (strict) + CLI/conformance/runOnce tests
bun run conformance -- --adapter @dirijen/adapter-pi       # validate any adapter package against the contract
```
