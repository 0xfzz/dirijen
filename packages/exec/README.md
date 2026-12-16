# @dirijen/exec

> A wrapper-side toolkit for NDJSON/stdio coding-agent CLIs (`defineExecAdapter`). **Not part of the Dirijen Protocol.**

`@dirijen/protocol` defines the contract (`AgentAdapter` / `AgentSession`) and stays transport-agnostic. `@dirijen/exec` sits beside it as an opt-in toolkit for wrappers that spawn CLI subprocesses speaking line-delimited JSON.

```ts
import { type AdapterSpec, defineExecAdapter, str } from '@dirijen/exec';

export const mySpec: AdapterSpec = {
  id: 'mytool',
  name: 'My Tool',
  argv: ['mytool', '--json'],
  probe: { binary: 'mytool' },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: false },
  rules: [
    { when: (line) => line.type === 'text', emit: 'text.delta', map: (line) => ({ text: str(line.text) ?? '' }) },
    { when: (line) => line.type === 'done', emit: 'turn.completed', map: () => ({ stopReason: 'end_turn' }) },
  ],
};

export default defineExecAdapter(mySpec);
```

## What it provides

- **Exec spec builder (`defineExecAdapter`)**: compiles declarative `AdapterSpec` definitions (argv flags, control frames, long-lived stdio sessions, permission modes, model lists, and pattern-matching event rules) into an `AgentAdapter`.
- **Subprocess transport (`runExec`, `openExecSession`)**: spawns children with synced `PWD`, bounded stdout/stderr framing, idle timeouts, and clean process-tree teardown.
- **Offline fixture testing (`replayMapLine`)**: feeds recorded `.ndjson` lines through a spec's `rules` without spawning a subprocess.
- **Typed field & MCP helpers**: `get`, `str`, `num`, `obj`, `isRecord`, `uniqueModels`, `permissionModesFrom`, `pageNewestFirst`, and shared JSON/JSONC MCP config + secret-redaction helpers (`readJsonConfig`, `stripJsonc`, `normalizeMcpStatus`, `sanitizeMcpTarget`, `mcpStatusesFromRecord`).
- **Harness-agnostic guard (`test/agnostic.test.ts`)**: scans `packages/protocol/src/`, `packages/runtime/src/`, and `packages/exec/src/` to ensure no concrete harness names leak into any of them.

Depends on `@dirijen/protocol` (importing only `@dirijen/protocol/adapter`).

## Tests

```bash
bun run test     # tsc (strict) + bun test: agnostic guard, spec builder, replay, MCP helpers, process-tree cleanup
```
