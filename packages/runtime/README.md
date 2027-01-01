# `@dirijen/runtime`

> The harness-agnostic execution engine for the Dirijen Protocol: sessions, turns, the ordered
> event bus, lifecycle FSM, policy, attention routing, transcript projection, SQLite persistence,
> recall, on-demand built-in/recipe skill preload, session MCP surface merging, and media ingestion.

`@dirijen/runtime` runs the contract defined in [`@dirijen/protocol`](../protocol/README.md) the
same way for every wrapper. Wrappers arrive as already-built `AgentAdapter` values and are
registered by id; the engine never knows a harness name. It opens no listeners and renders no UI —
hosts such as [`@dirijen/cli`](../cli/README.md) and [`@dirijen/web`](../web/README.md) call
`createDirijen(...)` and serve the returned `Dirijen` value.

## Quick start

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({
  adapters: [createClaudeAdapter()],
  stateDir: '/workspace/.dirijen', // persisted via SQLite; system of record
  interactive: true,               // a human or policy can answer attention requests
});
const session = await dirijen.sessions.create({
  adapterId: 'claude',
  cwd: '/workspace',
});
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

When `stateDir` is omitted the runtime resolves it through `@dirijen/platform`'s
`resolveStateDir` (`DIRIJEN_STATE_DIR` relative to `ctx.cwd()` → `<home>/.dirijen`,
matching CLI/web precedence). Project-local workspace artifacts live under `<cwd>/.ansambel`. Recall ranking/budgets/clock/instructions can be tuned with
`recallPolicy` (`RecallPolicy`, `RecallPolicy.now`, `RecallInstructions`), and media,
search, view, and transcript caps expose named option groups (`mediaLimits`,
`searchLimits`, `viewLimits`, `transcriptLimits`) with defaults preserved.

Omit `interactive` (default `false`) when nobody is reading; unanswered attention resolves via
`onNoAnswer` instead of hanging. See [`02 — API reference`](../protocol/docs/02-api.md) for the
full `Dirijen` surface (`adapters`, `sessions`, `attention`, `policy`, `events`).

### Read-only observers

`createDirijenReadOnly(...)` opens an existing state directory as a concurrent observer: no state
lock, a read-only database, no startup recovery, and a capability-guarded facade. Reads work while
the owning runtime holds the lock. Mutators never invoke adapters, publish events, or change
in-memory sessions/requests: registry writes (`adapters.register`/`unregister`), session mutators
(`setModel`, `setMode`, `setEffort`, `setConfig`, `resume`, `prepare`, `interrupt`, `steer`,
`close`, `compact`, `rollback`, `shell`, `stopTask`, `delete`, `rebuildRecallIndex`), policy adds,
and `attention.answer` (returns `'not_supported'`) are no-ops; state-creating operations
(`sessions.create`, `prompt`, `fork`, `importNative`, `resumeLatest`) reject with `INVALID_STATE`;
`adapters.login` and `installIntegration` report they were not performed; `close()` only releases
the observer's connection.

## Search and storage

Message text belongs to the harness. SQLite keeps only what Dirijen adds:

| Table | Holds |
|---|---|
| `core_search_refs` + `core_search_words` | a contentless FTS5 index of prompts, replies and titles: words, no text |
| `core_kept_messages` | text whose harness cannot give it back, zstd-compressed when long |
| `core_shared_values` | large harness lists (commands, models) once, by hash |

Quick search finds prompts, replies and titles, by whole word or prefix. Excerpts
come from the transcript. Regex search reads transcripts, so it also covers
thinking and tool text.

A database written before this layout holds a copy of every message. With
`transcriptCleanup: true` (the web server sets it) the runtime writes
`dirijen.db.backup`, then removes those copies one session at a time, keeping any
text the harness transcript lacks. A session whose transcript cannot be read is
left as it is and retried at the next start. Older versions of Dirijen do not
read the new index: restore the backup before going back.

## Engine at a glance

| Area | Source | Responsibility |
|---|---|---|
| Composition & facade | `runtime.ts`, `facade.ts`, `facade-readonly.ts`, `registry.ts`, `defaults.ts` | `createDirijen` / `createDirijenReadOnly`, read-only capability guard, adapter registry, runtime options, grouped `RUNTIME_DEFAULTS`, shutdown. |
| Sessions & turns | `sessions/sessions.ts`, `sessions/session/*` | Create/prompt/steer/queue/interrupt/resume/fork/compact/rollback/models/modes/effort/config, native import & history, recovery, queueing (64 waiting prompts per session by default; overflow rejects with typed `INVALID_STATE`), turn consumption, durable `turn_N` id restoration. Warm-up (`prepare({ warmup: true })`) and live `setModel` reports fold and publish over the bus, and `Session.availableEfforts` stays absent until learned (`[]` = learned none). |
| Lifecycle | `fsm.ts`, `sessions/session/guards.ts` | Table-driven 8-state `HarnessState` machine and promptable-operation guards. |
| Event bus | `bus.ts`, `ring-buffer.ts` | Ordered event stream, bounded in-memory tails (one per session plus one across sessions), lag notices, optional `oldestRetained` boundary. Replays after an evicted prefix are incomplete by definition, not silently lossless. |
| Attention & policy | `attention.ts`, `policy.ts` | Idempotent/generation-guarded attention routing and most-restrictive-wins policy rules with the chaining guard. |
| Transcript & views | `transcript.ts`, `views/*` | Pure event-log projection (`project`) and compiled recall views (full/brief/adaptive/transposed with pointers). |
| Persistence | `store.ts`, `store-*`, `store/*` | SQLite tables (`core_sessions`, `core_attention`, `core_events`), shared `openStateDatabase` bootstrap, migrations, locking, coalesced writes, per-session retention with delta compaction, words-only FTS5 search (see [Search and storage](#search-and-storage)). |
| Recall | `recall.ts`, `recall/*`, `recall-runtime*.ts` | Explicit session references, VCC views/workflow guidance (authoritative lossless full view, lossy summaries, fresh verification, exact citations), bounded context, `RecallPolicy` ranking/budget/search limits with deterministic `now`, host-configurable `RecallInstructions`, pointers, redaction. |
| Skills & session MCP | `skills/*`, `sessions/session/{mcp-surface,skill-preload}.ts` | Canonical bundled built-in + dynamic `dirijen-recipe-*` skill assets, deterministic frontmatter-preserving rendering/selection, strict `skill://dirijen/` resource URIs, one-time `<dirijen_skills>` index (one line per skill) + trigger-based prompt/queued/steer injection reset on compaction, removal of that injected context from replayed native history, memory-only capability-gated host MCP merge with sanitized `mcpStatus`. |
| Media & redaction | `media.ts`, `redact.ts` | Tool-event media ingestion into content-addressed `ToolMediaRef`s under `<stateDir>/media`; inline-binary defense-in-depth redaction; ordered rule-registry secret redaction with injectable custom rules. |
| Prompt blocks | `prompt-block.ts` | Compatibility re-export of `@dirijen/protocol/prompt-block`. |

## Public surface

| Import | Who uses it | Contents |
|---|---|---|
| `@dirijen/runtime` | hosts (CLI, web server, scripts, tests) | `createDirijen`, `createDirijenReadOnly`, `DirijenRuntimeOptions` (including session MCP/skill-preload provider options), `SessionLaunchOverride`, `mergeSessionMcpServers`/`sanitizeHostMcpStatus`, `createSkillPreloadTracker`, skills registry/render helpers, `project`, `redactSecrets`, `REDACTED`, `createRedactor`, `DEFAULT_REDACTION_RULES`, redaction types, `ingestToolEvent`, `mediaIdsFromStreamItem`, recall policy/instruction exports (`DEFAULT_RECALL_POLICY`, `resolveRecallPolicy`, `RecallPolicy`, `RecallInstructions`, `resolveRecallInstructions`), limit groups (`MediaLimits`, `SearchLimits`, `ViewLimits`, `TranscriptLimits`, `resolve*Limits`, `DEFAULT_*_LIMITS`), view helpers (`createTranscriptCompiler` per-runtime bounded LRU cache, `compileTranscript` stateless compile, `buildSessionView`, `resolveCompiledPointer`, compatibility `invalidateCompiledViews`), plus convenience re-exports of `@dirijen/platform` (`createCtx`, `SqlDriver`, `createBunSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`) and `@dirijen/protocol/prompt-block`. |
| `@dirijen/runtime` | CLI, web server, coordination, tests | Execution engine, session/turn lifecycle, store, bus, policy, attention, and recall. Pure prompt-block helpers live in `@dirijen/protocol/prompt-block`. |

Contract types (`Dirijen`, `Session`, `AgentEvent`, `CONTRACT_VERSION`, `ToolActivity`, …) are
imported from `@dirijen/protocol`; wrapper authors import `@dirijen/protocol/adapter`.

Tool events arrive normalized from wrappers (`ToolActivity`), but the runtime still owns the
safety boundary: `ingestToolEvent` stores transient inline image payloads via
`@dirijen/platform`'s `MediaStorePort`, replaces them with `ToolMediaRef` entries, and redacts
inline binary from raw `input`/`result`/`output` before the event reaches the bus, SQLite,
SSE, or transcript projection.

Secret redaction is a rule registry: `redactSecrets` applies `DEFAULT_REDACTION_RULES`, and
`createRedactor(extraRules)` appends host/vendor rule specs (`{ id, pattern, replace }`). Pass
the resulting `Redactor` via `createDirijen({ redactor })`, `createTranscriptCompiler({ redactor })`,
or `compileTranscript({ redactor })`; view caches key on redactor identity so custom strategies
never share entries with defaults.

## Boundaries & testing

Dependency direction is enforced by `test/boundaries.test.ts` and
`packages/exec/test/agnostic.test.ts` (workspace dependencies; generic npm libraries
`effect`/`valibot` are implementation helpers, never harness knowledge):

```
runtime  ─▶ @dirijen/protocol, @dirijen/platform
platform ─▶ @dirijen/protocol
protocol ─▶ (nothing)
runtime  ─✗─ adapter-*, @dirijen/exec, @dirijen/acp, @dirijen/cli, @dirijen/web
```

All I/O goes through the injected `AdapterCtx` and `SqlDriver` ports; tests use a fake harness
(`test/harness/`, `test/helpers.ts`) and temp `stateDir`s, with no real CLIs or mocking library.
Turn ids are derived from the persisted log tail at startup (`sessions/session/turn-id.ts`), so a
restart continues the sequence instead of reusing `turn_N`.
Property suites (`*.property.test.ts`) assert policy, FSM, bus, transcript, redaction, and
runtime invariants with fast-check.

```bash
bun run test        # strict tsc + package tests (offline, synthetic harnesses)
bun run demo        # examples/demo.ts — the whole loop via the public API
bun examples/demo.ts --attention   # + the attention round-trip
bun run bench       # bus, transcript, store, and recall benchmarks
```

Bounded TLA-ts models live under [`formal/`](./formal); see
[`formal/README.md`](./formal/README.md) and [`AGENTS.md`](./AGENTS.md) for package rules.

## Documentation

- [`AGENTS.md`](./AGENTS.md): runtime boundaries and invariants (read before changing code)
- [`packages/protocol/docs/01-concepts.md`](../protocol/docs/01-concepts.md): mental model
- [`packages/protocol/docs/02-api.md`](../protocol/docs/02-api.md): client-facing API
- [`packages/protocol/docs/07-operations.md`](../protocol/docs/07-operations.md): persistence,
  locking, process guarantees, limitations
- [`packages/protocol/AGENTS.md`](../protocol/AGENTS.md): contract boundary
- [`packages/web/README.md`](../web/README.md): example host over this engine
