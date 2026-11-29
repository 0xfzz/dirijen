# `@dirijen/web`

The Dirijen **web chat UI**: a browser app for driving coding-agent harnesses (Claude
Code, Codex, OpenCode, Antigravity), plus the `node:http` server that feeds it.

It is a *consumer* of [`@dirijen/core`](../core), exactly as an orchestrator would be.
It adds no harness knowledge of its own.

## The three jobs

In the PRD's order (`prds/07-prd/09-architecture.md` §9.2), and nothing else:

1. **host one core instance** — `createDirijen()` once per server;
2. **expose core over HTTP + SSE** — a *mechanical* 1:1 mapping of interface B onto
   our own wire (interface C);
3. **render a chat UI** — against those routes, never against core directly.

If a chat capability cannot be expressed through interface B, the fix belongs in
**B**, not here. That is rule **R2**, and it is what makes this package evidence that
core's API is complete rather than merely plausible.

```
   web  ─┐
         ├──▶  B: Dirijen   (the one surface every consumer shares)
  orch  ─┘
```

## Run it

```bash
npm install
npm run build      # esbuild → public/app.js, Tailwind v4 CLI → public/globals.css
npm start          # http://127.0.0.1:8788

# non-loopback requires a token; it will refuse to start without one
node server.ts --port 9000 --host 0.0.0.0 --token "$(openssl rand -hex 16)"
```

| Flag | Default | Meaning |
|---|---|---|
| `--port` | `8788` | TCP port |
| `--host` | `127.0.0.1` | Any non-loopback host **requires** `--token` |
| `--token` | — | Bearer token; also read from `DIRIJEN_WEB_TOKEN` |
| `--state-dir` | `./.state` | Where core persists sessions and the event log |
| `--turn-timeout` | `300000` | A turn that asks and is never answered must not hang forever |

The installed command is `dirijen-web`, and the package entrypoint is `server.ts`
(`startServer()`), so a test or another program can boot it in-process.

## Architecture

```
packages/web/
├─ server.ts               composition root: createDirijen() + HTTP + static
├─ src/server/             interface C: routes, SSE, static, token guard
├─ src/client/             React app: shell, thread, transcript, attention, controls
│  ├─ lib/api.ts           the typed wire client (fetch + SSE, reconnect/backfill)
│  ├─ components/ui/       22 vendored shadcn primitives
│  └─ styles/globals.css   the token layer (the single palette owner)
├─ src/shared/api.ts       the wire schema — derived from core's `Dirijen`
├─ public/                 build output, served at runtime
└─ test/                   tsc + node:test, real server + real core
```

### Boundaries

| Rule | Meaning |
|---|---|
| **R1** | Import only `@dirijen/core` (the entrypoint). The one exception is a **type-only** import of the declared `@dirijen/core/adapter` subpath at the composition root, because installing wrappers needs the interface-A `AdapterSpec` type and the entrypoint does not re-export it. |
| **R2** | No capability lives only in the UI. If the browser needs it, B gets it first. |
| **R3** | Core never imports `web`. Dependency direction is one-way: `web → core`. |
| **R4** | The server holds no session state. Restarting it is lossless. |

`src/server/**` may import `@dirijen/core`; `src/client/**` may not — the browser
speaks interface C, and `src/shared/api.ts` is type-only so the browser bundle
contains **zero core code**.

## Interface C

A mechanical map of interface B. One route = one core call, its argument, its result.
`test/wire-parity.test.ts` reads the real route table and fails if a route ever grows
logic of its own, so the table cannot drift from the contract.

One deliberate departure: `POST /api/sessions/:id/prompt` answers **202** as soon as
the turn *starts* (`await: false` is core's own semantics). A turn can legitimately
block for minutes on a human; an HTTP request must not. Progress arrives on the SSE
stream, which is the API.

SSE framing rules that matter: **no `event:` name** (the type travels in `data`, so a
new event type is never silently missed), `id:` carries the `seq`, a `: connected`
comment then 15 s `: ping` heartbeats, and `Last-Event-ID`/`?since=` are honoured so a
reconnect is gap-free and duplicate-free.

## Design system

Visually consistent with the reference app at
`pi-workflow-extensions/web`, and deliberately **not** dependent
on it. The tokens (`src/client/styles/globals.css`), the 22 shadcn primitives, the
theme module and its pre-paint script are copied so the two apps share a design
language without sharing a codebase.

Build: **esbuild + the Tailwind v4 CLI**, driven from CSS. No Vite, no PostCSS, no
`tailwind.config.js` — the same zero-extra-tooling route the reference takes. This is
the one place in the repo where a build step exists, which is precisely why `web` is
its own package (`08-code-patterns.md` §8.1 binds *core* to "no build step").

## Security (v1)

- Binds `127.0.0.1` by default; **refuses to start** on a non-loopback host without a token.
- Token compared in constant time; accepted as `Authorization: Bearer` or `?token=`
  (SSE cannot set headers), and the query token is stripped before routing.
- Same origin for UI and API: no CORS surface, no cookies, no CSRF story.
- Static serving resolved and confined to `public/`; traversal and file-looking
  unknown paths get `404`, never the app shell.
- Every agent-emitted string renders as a text node. No `dangerouslySetInnerHTML`, no
  HTML parsing of model output.

## Tests

```bash
npm test           # tsc, then node:test
npm run typecheck
```

Tests boot a **real** server with a **real** core instance and talk over real HTTP.
The only substitution is the harness: `test/fixtures/agent.mjs` speaks the same NDJSON
convention a real CLI does, so the suite needs no installed binary and no API key.

Covered: interface C breadth, `202` prompts, SSE backfill and `Last-Event-ID`,
attention idempotency and the generation guard, transcript projection, export, policy,
error→status mapping, the token guard, web-root containment, the bind-time refusal,
concurrency, reconnect/restart, hostile input and misbehaving harnesses — plus the
route↔B parity guard.

## Documents

| Doc | What it is |
|---|---|
| [`docs/PLAN.md`](./docs/PLAN.md) | **The plan.** Architecture, UI consistency contract, interface C, FR mapping, security, tests, milestones, open decisions. |
| [`docs/research/reference-ui-design-system.md`](./docs/research/reference-ui-design-system.md) | The design-system inventory being matched: tokens with values, build pipeline, primitive surfaces, shell, theme, reuse table. |
| [`docs/research/prd-dirijen-web.md`](./docs/research/prd-dirijen-web.md) | Every normative PRD requirement for this package, with sources, plus a gap table. |

## Relationship to `sample-web-client`

[`sample-web-client`](../../sample-web-client) is the **proven skeleton**: the same
wire, demonstrated with a vanilla-JS UI whose purpose is debugging core. `@dirijen/web`
promoted that server essentially unchanged (slice **W0**) and replaced the UI with the
real design system. The sample stays as the protocol's reference implementation.

## Deliberately not here (v1)

Accounts/auth · teams · file/image upload · in-browser file editing · diff-review UI ·
orchestration views · mobile polish · plugin marketplace · WebSocket transport.

Core opens **no listeners**. This package owns the only one.