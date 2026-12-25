# @dirijen/exec

> A wrapper-side toolkit for NDJSON/stdio coding-agent CLIs (`defineExecAdapter`). **Not part of the Dirijen Protocol.**

`@dirijen/protocol` defines the contract (`AgentAdapter` / `AgentSession`) and stays transport-agnostic. `@dirijen/exec` sits beside it as an opt-in toolkit for wrappers that spawn CLI subprocesses speaking line-delimited JSON.

```ts
import { type AdapterSpec, defineExecAdapter, str } from '@dirijen/exec';

export const mySpec: AdapterSpec = {
  id: 'mytool',
  name: 'My Tool',
  launch: { argv: ['mytool', '--json'] },
  probe: { binary: 'mytool' },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: false },
  rules: [
    { event: 'text.delta', when: (line) => line.type === 'text', set: { text: (line) => str(line.text) ?? '' } },
    { event: 'turn.completed', when: (line) => line.type === 'done', set: { stopReason: () => 'end_turn' } },
  ],
};

export default defineExecAdapter(mySpec);
```

## What it provides

- **Exec spec builder (`defineExecAdapter`)**: compiles declarative `AdapterSpec` definitions (argv flags, control frames, long-lived stdio sessions, permission modes, model lists, and pattern-matching event rules) into an `AgentAdapter`. One `compileRulesForSpec` wiring path applies the spec's `streamFormat`, structured attention, and side-band hooks consistently to one-shot runs, long-lived sessions, and replay. Spec-level `controlTimeoutMs` (default `DEFAULT_CONTROL_REPLY_MS` = 10 s) and `limits.transport` (`killGraceMs`, `lineCleanupTimeoutMs`) are forwarded to `runExec`/`openExecSession`.
- **Canonical tool normalization (`tools: ToolNormalizerSpec` from `@dirijen/harness-kit`)**: exec builders attach normalized `activity` on `tool.call` / `tool.result` events automatically; transient inline image content is ingested by the runtime into `ToolMediaRef`s. See [`@dirijen/harness-kit`](../harness-kit/README.md) and [04 §10](../protocol/docs/04-adapters.md#tool-normalization).
- **Subprocess transport (`runExec`, `openExecSession`)**: spawns children through the shared harness-kit stdio process helper (`spawnStdioProcess`/`startLineReader`) with synced `PWD`, line-framed stdio, and clean process-tree teardown.
- **Offline fixture testing (`replayMapLine`)**: feeds recorded `.ndjson` lines through a spec's `rules` without spawning a subprocess.
- **Typed field & MCP helpers**: `get`, `str`, `num`, `obj`, `isRecord`, `uniqueModels`, `permissionModesFrom`, `pageNewestFirst`, and shared JSON/JSONC MCP config + secret-redaction helpers (`readJsonConfig`, `stripJsonc`, `normalizeMcpStatus`, `sanitizeMcpTarget`, `mcpStatusesFromRecord`).
- **Harness-agnostic guard (`test/agnostic.test.ts`)**: scans `packages/protocol/src/`, `packages/runtime/src/`, `packages/exec/src/`, `packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`, and `packages/runtime/test/` to ensure no concrete harness names leak into any of them.

Depends on `@dirijen/protocol`, `@dirijen/harness-kit`, and `@dirijen/platform` (plus the generic `effect` library).

## Tests

```bash
bun run test     # tsc (strict) + bun test: agnostic guard, spec builder, replay, MCP helpers, process-tree cleanup
```
