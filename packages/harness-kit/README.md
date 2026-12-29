# `@dirijen/harness-kit`

> Shared wrapper-side toolkit for Dirijen harness adapters and protocol toolkits:
> `BaseSpec`, capability/attention derivation, data readers, MCP/command/integration
> helpers, JSON-RPC stdio transport, event queue, and the canonical tool-activity
> normalizer used by `@dirijen/exec`, `@dirijen/acp`, and hand-written adapters.

This package sits beside [`@dirijen/protocol`](../protocol/README.md) (the pure contract) and
[`@dirijen/platform`](../platform/README.md) (OS/SQLite bindings). It holds reusable, harness-
agnostic pieces that wrapper packages opt into; the protocol itself never imports it.

## Quick start

Use a normalizer when a harness's native tool names or payloads need canonicalization:

```ts
import type { ToolNormalizerSpec } from '@dirijen/harness-kit';

const tools: ToolNormalizerSpec = {
  classify: ({ name, kind, title, input }) => {
    // Return { operation, label? } for this harness's native names/kinds,
    // or undefined to fall back to `kind` → operation → 'other'.
    return undefined;
  },
  describeInput: (input, classified) => ({
    // subject?, facts?, changes?, content?, error?
  }),
  describeResult: (result, input, classified) => ({
    // content?, changes?, facts?, error?
  }),
};
```

`BaseSpec.tools` accepts this spec in `@dirijen/exec` and `@dirijen/acp`. Transport builders run
`normalizeToolEvent` on every `tool.call` and `tool.result` automatically. File auth probes resolve
`xdg: 'config' | 'data'` through `xdgConfigHome`/`xdgDataHome` (`$XDG_CONFIG_HOME` or
`$HOME/.config`; `$XDG_DATA_HOME` or `$HOME/.local/share`), while `configDirEnv` keeps the legacy
single-home-segment override. Prefer this over emitting raw vendor payloads into protocol events:

- `classify` maps native names (`Bash`, `read_file`, `apply_patch`, …) to canonical operations
  (`read`, `write`, `edit`, `delete`, `move`, `list`, `search`, `shell`, `fetch`, `web_search`,
  `plan`, `question`, `agent`, `media`, `mcp`, `other`) plus a short action label.
- `describeInput` / `describeResult` add canonical `subject`, `facts`, `changes`, `content`, and
  `error`. Generic helpers extract text/diff/file-change content from common payload keys when a
  spec does not override them.
- Media results are transient: use `content: [{ type: 'media', media: { mediaType, data, name? } }]`.
  The runtime compresses, content-addresses, and replaces them with persisted `ToolMediaRef`
  entries; inline base64/data URLs never survive to the event log, SSE, snapshots, exports, or
  browser offline cache.

## What it exports

| Area | Key exports |
|---|---|
| Base spec & validation | `BaseSpec`, `validateSpec`, `SpecLimits` (`limits.probe` / `limits.transport`), `DEFAULT_SPEC_LIMITS`, `DEFAULT_PROBE_LIMITS`, `DEFAULT_TRANSPORT_LIMITS`, capability derivation (`capabilitiesFor`, `attentionFor`) |
| Probe/auth helpers | `probeWith`, `modelsWith`, `loginWith`, `resolveConfigDir`, `resolveHomeDir` (delegates to platform `HOME` → `USERPROFILE` → fallback → host default), `xdgConfigHome`, `xdgDataHome`, `sanitizeAuthLabel` |
| Data readers & helpers | `get`, `str`, `num`, `obj`, `isRecord`, `uniqueModels`, `permissionModesFrom`, `pageNewestFirst`, `releaseEvictedToolCalls`, command markdown/discovery helpers, text/truncation/quota/env helpers |
| MCP & integrations | `readJsonConfig`, `stripJsonc`, `normalizeMcpStatus`, `sanitizeMcpTarget`, `mcpStatusesFromRecord`, `createAdapterIntegrationMethods`, target inspection/install helpers |
| Tool normalization | `normalizeToolEvent`, `normalizeToolEvents`, `classifyTool`, `buildToolActivity`, `extractToolContent`, `readableContentText`, `redactInlineBinary`, `containsInlineMedia`, `toolFileChangesFromInput`, `toolFileChangesFromResult`, `summarizeUnifiedDiff`, `unifiedDiffFor`, `operationForKind`, `subjectFromLocations`, plus `ToolNormalizerSpec` / `ClassifiedTool` / `ToolPayloadFormat` types and default format data (`DEFAULT_TOOL_FORMATS`, field key tables) |
| Transports | `startJsonRpcStdioTransport` (shared pending registry + spawned stdio process/PWD env sync), `spawnStdioProcess`, `startLineReader`, `captureProcess` (shared probe/CLI capture), `createCoreCliRunner` (with optional timeout/capture/kill-grace/line-cleanup options), `createEventQueue`, `readLfLines` |

Spec-level `limits` let wrappers tune probe/auth/model/login timeouts and character caps,
transport kill grace, JSON-RPC graceful-exit wait, CLI runner timeout/cap, and line-reader
cleanup timeout without module edits; omitted fields preserve the defaults above and explicit
per-spec fields (`ProbeAuthSpec.timeoutMs`, `ModelListSpec.timeoutMs`, `LoginSpec.timeoutMs`,
etc.) take precedence. Version probes default to 5s; an explicit `versionTimeoutMs: 0` keeps
the unbounded opt-out.

For streamed native transcripts, `pageNewestFirst(cursor, limit)` returns a bounded newest-page accumulator (default 40, maximum 200). Each `add()` reports released messages as well as admission. Pass those released messages and the adapter's own identity-checked block registry to `releaseEvictedToolCalls` when pruning tool pairing; do not delete a same-ID replacement merely because an older message left the window.

## Boundaries

- Depends on `@dirijen/protocol` and `@dirijen/platform` (plus generic `diff`, `effect`, and
  `valibot` libraries). It must never import a concrete adapter or `@dirijen/runtime`.
- Pure helper modules (`data/helpers-pure.ts`, `data/mcp-pure.ts`,
  `data/integrations-pure.ts`, `data/commands-pure.ts`) and the tool normalizer are tested
  offline; they have no `node:*`/`@dirijen/platform` imports and accept injected env/home/FS
  ports. Host bindings live in the sibling modules. No harness names live in `src/`.
  `ToolNormalizerSpec.formats` / `subjectKeys` let adapters own field alias tables and
  patch/result hooks; the `DEFAULT_TOOL_FORMATS` preset preserves legacy payload shapes
  until adapters migrate to their own format data.
- Protocol contract details for tool activity live in
  [`03 — Adapter contract`](../protocol/docs/03-adapter-contract.md#canonical-tool-activity) and
  [`04 — Exec specs`](../protocol/docs/04-adapters.md#tool-normalization).

## Tests & formal models

```bash
bun run typecheck   # strict TypeScript
bun run test        # typecheck + unit/property tests (helpers, permissions, tools, transports, Effect lifecycles)
```

Bounded TLA-ts models live under [`formal/`](./formal); see
[`formal/README.md`](./formal/README.md).
