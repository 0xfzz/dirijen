# Architecture

Dirijen is a small core surrounded by adapters. The core defines one protocol and runs one engine; each adapter translates a single coding-agent harness into that protocol. Clients such as the CLI and web app only talk to the core.

This document explains the system one part at a time.

## 1. The big picture

There are four roles:

- **Harnesses** are external coding-agent CLIs (Claude Code, Codex, OpenCode, Antigravity, Pi, Command Code, and others).
- **Adapters** know how to talk to one harness.
- **Dirijen core** exposes one API for sessions, prompts, events, and transcripts.
- **Clients** are apps or scripts built on that API.

```mermaid
flowchart LR
  subgraph Harnesses["Harnesses (external CLIs)"]
    H1["Coding agent CLI A"]
    H2["Coding agent CLI B"]
    H3["Coding agent CLI C"]
  end

  subgraph Adapters["Adapters (packages/adapter-*)"]
    A1["Adapter A"]
    A2["Adapter B"]
    A3["Adapter C"]
  end

  subgraph Core["Dirijen core"]
    P["@dirijen/protocol<br/>contract and types"]
    R["@dirijen/runtime<br/>sessions, events, transcripts, storage"]
    R --> P
  end

  subgraph Clients["Clients"]
    C1["@dirijen/cli"]
    C2["@dirijen/web"]
    C3["Your own app"]
  end

  H1 <--> A1
  H2 <--> A2
  H3 <--> A3
  A1 --> P
  A2 --> P
  A3 --> P
  C1 --> R
  C2 --> R
  C3 --> R
```

The important rule: **the core never knows a harness name**. Adding support for a new harness means adding an adapter package, not changing the runtime.

## 2. Package layers

The repository is a monorepo with strict dependency direction. Higher layers depend on lower layers, never the reverse.

```mermaid
flowchart BT
  subgraph F["Foundation"]
    direction LR
    P["@dirijen/protocol<br/>the shared contract"]
    PL["@dirijen/platform<br/>OS and SQLite"]
  end

  subgraph E["Engine & Coordination"]
    R["@dirijen/runtime<br/>sessions, events, transcripts, recall"]
    CO["@dirijen/coordination<br/>P1-P10 multi-agent coordination primitives"]
  end

  subgraph H["Harness layer"]
    direction LR
    T["Shared toolkits<br/>harness-kit · exec · acp"]
    A["Harness adapters<br/>adapter-claude · codex · opencode · agy · pi · commandcode"]
  end

  subgraph C["Apps and extensions"]
    direction LR
    CLI["@dirijen/cli"]
    WEB["@dirijen/web"]
    SDK["@dirijen/web-sdk"]
    EXT["plugins/* · plugin-annotation"]
  end

  F --> E
  F --> H
  E --> C
  H --> C
  A -. uses .-> T
  WEB -. uses .-> SDK
  EXT -. uses .-> SDK
```

| Layer | Packages | Purpose |
|---|---|---|
| Foundation | `@dirijen/protocol`, `@dirijen/platform` | The contract plus the OS/SQLite/media-store binding layer used to run it. |
| Harness layer | `@dirijen/adapter-*`, `@dirijen/exec`, `@dirijen/acp`, `@dirijen/harness-kit` | One adapter per harness, plus shared helpers for exec-based and ACP-based adapters. |
| Engine | `@dirijen/runtime`, `@dirijen/coordination` | Runs sessions, turns, events, attention, transcripts, storage, search, recall, and multi-agent coordination primitives. |
| Apps and extensions | `@dirijen/cli`, `@dirijen/web`, `@dirijen/web-sdk`, `@dirijen/plugin-annotation`, `plugins/*` | User-facing products, the shared web/plugin SDK, optional plugin annotation UI infrastructure, and workspace plugins built on the layers below. |

### Packages

| Package | What it does |
|---|---|
| [`@dirijen/protocol`](packages/protocol) | The shared contract and types every other package depends on. No I/O or runtime logic. |
| [`@dirijen/platform`](packages/platform) | OS, SQLite, and media-store bindings for Bun. |
| [`@dirijen/harness-kit`](packages/harness-kit) | Shared transport-neutral toolkit for harness adapters and toolkits (probe, event queue, JSON-RPC stdio, MCP, integrations, commands). |
| [`@dirijen/exec`](packages/exec) | The exec (NDJSON/stdio) wrapper builder and adapter helper toolkit. |
| [`@dirijen/acp`](packages/acp) | The Agent Client Protocol (ACP) toolkit for wrapper authors. |
| [`@dirijen/plugin-annotation`](packages/plugin-annotation) | Optional image-annotation toolkit for plugins (geometry, history, canvas editor, prompt serialization). |
| [`@dirijen/runtime`](packages/runtime) | The engine: sessions, turns, events, attention requests, transcript projection, tool-media ingestion, persistence, search, and recall. |
| [`@dirijen/coordination`](packages/coordination) | Composable multi-agent coordination primitives (participant, mailbox, journal, broker, authority, workspace, watch, attention bridge, agent catalog). |
| [`@dirijen/adapter-*`](packages) | One wrapper per harness, such as Claude Code, Codex, OpenCode, Antigravity, Pi, and Command Code. |
| [`@dirijen/cli`](packages/cli) | The `dirijen` terminal client, one-shot runner, conformance runner, and unified stdio MCP server (`dirijen mcp`). |
| [`@dirijen/web`](packages/web) | A browser chat UI and HTTP/SSE server built on the runtime. |
| [`@dirijen/web-sdk`](packages/web-sdk) | SDK for building web plugins and UI extensions. |

## 3. The adapter boundary

An adapter is a value passed to the runtime. It implements a single port (`AgentAdapter`) and opens a session object (`AgentSession`) that turns a prompt into a stream of protocol events.

```mermaid
flowchart LR
  subgraph Runtime["@dirijen/runtime"]
    REG["Adapter registry"]
    SESS["Session runner"]
  end

  subgraph Adapter["One adapter package"]
    AD["defineAdapter / createXxxAdapter"]
    MAP["Harness-specific parsing"]
  end

  HARNESS["Harness process or protocol"]

  REG --> AD
  SESS --> AD
  AD --> MAP
  MAP <--> HARNESS

  HARNESS -- "harness output" --> MAP
  MAP -- "AgentEvent stream" --> SESS
  SESS -- "prompt / steer / control" --> AD
```

What belongs in an adapter:

- Launching or connecting to its harness.
- Translating harness messages into `AgentEvent`s.
- Translating prompts, interrupts, resume, and controls back to the harness.
- Detecting capabilities, models, modes, MCP configuration, and native history.

What belongs in the runtime:

- Session lifecycle and turn management.
- The ordered event bus.
- Attention routing and policy.
- Transcript projection and persistence.
- Tool-event media ingestion (`ingestToolEvent`): transient inline image payloads are stored
  through `@dirijen/platform`'s content-addressed media store and replaced with `ToolMediaRef`s
  before the event reaches the bus, SQLite, SSE, or transcript.

### Canonical tool activity

`@dirijen/protocol` owns the harness-neutral `ToolActivity` contract
(`operation`, `subject`, `facts`, `changes`, `content`, `error`, `nativeName`).
`@dirijen/harness-kit` provides the shared `ToolNormalizerSpec` / `normalizeToolEvent`
machinery that `@dirijen/exec` and `@dirijen/acp` run automatically for every
`tool.call` / `tool.result`; adapter packages may add a harness-specific `tools` table for
native names and payloads. The legacy raw `kind`/`title`/`input`/`result` fields stay on events
so old logs and third-party adapters without `activity` keep rendering through the client's
legacy fallback. Persisted media content is always a `ToolMediaRef` — never inline base64 or a
data URL.

The protocol package contains no concrete adapter and no I/O. This separation is enforced by boundary tests.

## 4. How a prompt flows

A client creates a session once, then sends prompts to it. The runtime calls the adapter, collects harness events, stores them, and lets clients stream or read the transcript.

```mermaid
sequenceDiagram
  participant Client
  participant Runtime
  participant Adapter
  participant Harness

  Client->>Runtime: sessions.create(adapterId, cwd)
  Runtime-->>Client: Session
  Client->>Runtime: sessions.prompt(sessionId, text)
  Runtime->>Adapter: open or reuse session
  Adapter->>Harness: start / send prompt
  Harness-->>Adapter: raw output
  Adapter-->>Runtime: AgentEvent stream
  Runtime->>Runtime: validate, persist event, update state
  Runtime-->>Client: stream events / transcript
  Harness-->>Adapter: turn finished
  Adapter-->>Runtime: turn.completed
  Runtime-->>Client: completed Turn
```

Every session has one ordered event log. A transcript is not separate state; it is a projection of that log. That makes reopening a thread and keeping the UI in sync deterministic.

## 5. Runtime internals

The runtime is the execution engine. It is harness-agnostic and contains no HTTP server or UI.

```mermaid
flowchart TB
  API["Dirijen API<br/>sessions / events / attention / policy"]
  SESS["Sessions and turns<br/>create, prompt, steer, queue, interrupt, resume, fork"]
  BUS["Ordered event bus"]
  PROJ["Transcript projector<br/>messages from event log"]
  STORE["SQLite store<br/>sessions, events, search index"]
  RECALL["Recall runtime<br/>views, pointers, explicit mentions"]
  ATT["Attention router and policy"]
  ADAPTERS["Agent adapters"]

  API --> SESS
  API --> BUS
  API --> PROJ
  API --> ATT
  API --> RECALL
  SESS --> ADAPTERS
  ADAPTERS --> SESS
  SESS --> BUS
  SESS --> ATT
  BUS --> STORE
  BUS --> PROJ
  STORE --> PROJ
  STORE --> RECALL
  RECALL --> PROJ
```

In plain terms:

- **Sessions and turns** own the lifecycle. A turn runs one prompt and collects events.
- **The event bus** gives every event an ordering and lets clients subscribe.
- **The store** persists sessions and events locally in SQLite.
- **The projector** turns the event log into messages and blocks for the UI.
- **Attention** handles permission prompts and questions from the agent.
- **Recall** builds read-only transcript views for past sessions.
- **Media ingestion** converts transient tool-image payloads into content-addressed
  `ToolMediaRef`s on disk before events are persisted or streamed.

## 6. Session recall (on demand)

Recall has one trigger: the user mentions or drags a past session into the current prompt. It works for sessions from the same harness and from other supported harnesses. There is no automatic background recall.

```mermaid
sequenceDiagram
  participant User
  participant Composer
  participant WebServer
  participant Runtime
  participant Store
  participant Agent

  User->>Composer: types @session: or drags a session
  Composer->>WebServer: prompt text + explicit session reference
  WebServer->>WebServer: strip mention token from visible text
  WebServer->>Runtime: prompt with explicit context reference
  Runtime->>Store: load referenced session transcript
  Store-->>Runtime: messages and compiled view
  Runtime-->>Agent: prompt + bounded recalled context
  Runtime-->>WebServer: recall.applied annotation
  WebServer-->>User: clean prompt + mention chip in transcript
```

Views are compiled in four forms:

| View | Best for |
|---|---|
| `full` | Lossless transcript with stable line numbers. |
| `brief` | A quick outline of what happened. |
| `adaptive` | Only the parts relevant to a query, with pointers back to `full`. |
| `transposed` | A flat list of matching lines. |

Pointers look like `[ses_abc:L120-L148]` and can be expanded with the unified `dirijen mcp` recall tools (`recall_search`/`recall_view`, including `contextLines` and `cursor` paging), the CLI fallback, or the runtime view API. The VCC recovery workflow treats `full` as authoritative, keeps `brief`/`adaptive`/`transposed` and compact summaries clearly scoped/lossy, and requires fresh file verification plus exact `sessionId:line-range` citations.

## 6.1 Session-scoped MCP and on-demand skills

Every host (web, CLI one-shot, coordination daemon) attaches a session-scoped MCP surface without writing harness config files: `@dirijen/coordination` runs a loopback bridge with per-session bearer tokens, and `@dirijen/runtime` merges the reserved `dirijen` MCP spec into the in-memory launch spec only when the adapter advertises `capabilities.mcp`. Host-injected status entries are sanitized (no env/tokens), tokens are revoked on session close/delete/host shutdown, and plugin `agent:tools` calls dispatch through the same bridge with schema validation, hooks, bounded queues, and session-KV cleanup.

Built-in `dirijen-agent`/`dirijen-recall` and dynamic `dirijen-recipe-*` skills ship in `packages/runtime/src/skills/assets/`. Sessions receive a compact `<dirijen_skills>` index once, then full or live-rendered skill bodies on triggers across prompts, queued turns, and steers; compaction resets the preload so guidance is re-established. Delivered skills are tracked by version/digest, never persisted, and remain guidance only — catalog, caps, scopes, CAS, worktrees, and deadlines stay enforced server-side.

## 7. Web app and plugins

The browser UI never imports the protocol or runtime directly. It talks to `@dirijen/web` through HTTP and SSE, and both the web host and plugins depend on `@dirijen/web-sdk`.

```mermaid
flowchart LR
  subgraph Browser["Browser"]
    UI["React UI<br/>packages/web/src/client"]
    PLUGIN_UI["Plugin client entries"]
  end

  subgraph Server["Web server<br/>packages/web/src/server"]
    ROUTES["HTTP + SSE routes"]
    STATE["Client state<br/>workspaces, panes, drafts"]
    HOOKS["Plugin server hooks"]
  end

  subgraph Core["Core"]
    RT["@dirijen/runtime"]
  end

  subgraph SDK["Shared contracts"]
    WSDK["@dirijen/web-sdk"]
  end

  UI --> WSDK
  PLUGIN_UI --> WSDK
  UI -- "HTTP / SSE" --> ROUTES
  ROUTES --> RT
  ROUTES --> STATE
  ROUTES --> HOOKS
  HOOKS --> RT
  PLUGIN_UI -. "plugin APIs" .-> WSDK
  ROUTES -.-> WSDK
```

The web server is the composition root: it creates the runtime, opens the database, starts plugins, mounts routes, and serves the built UI. Plugins extend it through `@dirijen/web-sdk` without importing the host implementation. Tool images stored by the runtime are served through the auth-protected, immutable `/api/media/:id` route; transcript tool blocks render canonical `ToolActivity` with a legacy fallback for older logs.

## 8. Extending Dirijen

There are two normal extension paths:

```mermaid
flowchart TB
  START["Need to extend Dirijen"] --> Q{"What are you adding?"}
  Q -- "New agent harness" --> ADAPT["Create an adapter package<br/>bun run adapter:create"]
  Q -- "UI or workflow feature" --> PLUGIN["Create a web plugin<br/>bun run plugin:create"]
  Q -- "Core capability" --> PROTO["Define the contract in @dirijen/protocol"]
  PROTO --> RUNTIME["Implement it in @dirijen/runtime"]
  RUNTIME --> CLIENT["Expose it in CLI or web"]

  ADAPT --> MANIFEST["dirijen.adapter.json + createAdapter()"]
  MANIFEST --> INSTALL["Install via Settings → Harnesses"]
  PLUGIN --> SDKAPI["Use @dirijen/web-sdk contracts and UI kit"]
  SDKAPI --> HOST["Host loads plugin at runtime"]
```

**Adding a harness** should not touch `@dirijen/protocol` or `@dirijen/runtime`.

**Adding a plugin** should not touch `@dirijen/web` internals.

If a feature needs a new contract type, it starts in `@dirijen/protocol` and then flows down through the runtime and clients.

## 9. Where state lives

| Kind of state | Owner | Location |
|---|---|---|
| Session events, transcripts, search index | `@dirijen/runtime` | Local SQLite state store (`<stateDir>/dirijen.db`, default `<home>/.dirijen`) |
| Tool media (images) | `@dirijen/runtime` + `@dirijen/platform` | Content-addressed files under `<stateDir>/media`; events/transcripts hold `ToolMediaRef` metadata only |
| Workspaces, panes, drafts, prompt history | `@dirijen/web` client state | Local SQLite state store (same `<stateDir>/dirijen.db`) |
| Harness configuration | Adapter packages | Each harness's own config |
| Plugin settings and scoped key-value data | `@dirijen/web-sdk` | Host SQLite store |

Runtime data stays out of source control. State directories, databases, logs, and local environment files are gitignored.

## 10. Design rules in one page

- **One contract:** all clients and adapters agree on `@dirijen/protocol`.
- **Ports and adapters:** the runtime depends on the adapter interface, never a concrete harness.
- **No harness names in the core:** enforced by tests.
- **One event stream:** everything observable is derived from ordered events.
- **Transcripts are projections:** the UI can reopen a thread without rerunning the harness.
- **Canonical tool activity:** wrappers normalize native tool calls into `ToolActivity` once at
  the boundary; legacy raw fields stay for old logs and third-party adapters.
- **Transient media at the boundary:** inline image payloads are ingested into
  content-addressed `ToolMediaRef`s; inline base64/data URLs never persist, stream, or enter the
  offline cache.
- **Recall is explicit:** mentioning a session (or running an explicit recall/search) is the only way to recall another session; nothing is injected automatically.
- **Injected I/O:** processes, files, clocks, and SQLite go through explicit ports.
- **Open extension surface:** plugins extend UI, routes, hooks, and harness providers through `@dirijen/web-sdk`.

## Further reading

- [`README.md`](README.md): project overview and quick start
- [`packages/protocol/README.md`](packages/protocol/README.md) and [`docs/01-concepts.md`](packages/protocol/docs/01-concepts.md): protocol concepts
- [`packages/runtime/README.md`](packages/runtime/README.md) and [`packages/runtime/AGENTS.md`](packages/runtime/AGENTS.md): engine and boundaries
- [`packages/platform/README.md`](packages/platform/README.md): OS, SQLite, and media-store bindings
- [`packages/web/README.md`](packages/web/README.md) and [`docs/01-architecture.md`](packages/web/docs/01-architecture.md): web host details
- [`packages/web-sdk/docs/01-plugin-architecture.md`](packages/web-sdk/docs/01-plugin-architecture.md): plugin architecture
- [`plugins/README.md`](plugins/README.md): workspace plugin index
