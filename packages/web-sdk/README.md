# `@dirijen/web-sdk`

Shared contracts, plugin lifecycle/runtime APIs, the Unified Display IR, and the reusable UI kit & client ports shared by `@dirijen/web` and external Dirijen plugins (dependency inversion).

## Package Layout

```
packages/web-sdk/
├─ package.json         public subpath exports (never deep-import internals)
├─ tsconfig.json
├─ docs/                reference manual ([`00-index.md`](./docs/00-index.md))
├─ scripts/
│  └─ create-plugin.mjs scaffold CLI (`bun run plugin:create` from repo root)
├─ template/            starter TSX/TS plugin template copied by `create-plugin.mjs`
├─ test/                unit tests (`bun run typecheck && bun test test/*.test.ts`)
└─ src/
   ├─ index.ts          isomorphic contracts, Display IR types, manifest vocabulary
   ├─ contracts/        shared wire & domain types (`api.ts`, `file-kind.ts`, `git-types.ts`, `prompt-reference.ts`)
   ├─ display/          Display IR types & translator adapter registry
   ├─ plugins/          manifest schema, lifecycle FSM, topological load-order resolver
   ├─ server/           Node/Hono plugin server context, core hook pipeline, HTTP errors, settings, SSE
   ├─ dev/              `buildPlugin()` (`Bun.build` primary / `esbuild` Node fallback + `__DIRIJEN_HOST__` shim + `@layer`) and `lintPluginUi()`
   ├─ client/
   │  ├─ api/           segmented interface-C HTTP/SSE API ports (`panes.ts`, `sessions.ts`, `workspaces.ts`, ...)
   │  ├─ hooks/         React viewport & layout hooks (`@dirijen/web-sdk/client/hooks`, `@dirijen/web-sdk/client/hooks/*`)
   │  ├─ plugins/       browser `ClientPluginSdk` context, pane template registry & extension registries
   │  └─ runtime/       transport, error formatting, storage, viewport & shell layout persistence
   └─ ui/
      ├─ components/    13 shared composites + `ui/` (22 shadcn primitives)
      ├─ lib/           `utils.ts` (`cn`, `resolvePortalContainer`) & `format.ts`
      └─ runtime/       Unified `DisplayRenderer`, `<Slot />`, `<Overridable />`, `PluginErrorBoundary`
```

## Subpaths

| Subpath | Contents |
|---|---|
| `@dirijen/web-sdk` | Isomorphic wire contracts, Display IR types, plugin manifest types |
| `@dirijen/web-sdk/display` | Display IR + adapter registry |
| `@dirijen/web-sdk/ui` | shadcn primitives, shared UI composites, `<Slot />`, `<Overridable />`, `DisplayRenderer` |
| `@dirijen/web-sdk/ui/utils` | `cn()` and portal helpers |
| `@dirijen/web-sdk/ui/format` | Path, time, and clipboard formatting helpers |
| `@dirijen/web-sdk/plugins` | Plugin manifest schema, lifecycle FSM, and dependency-order resolver |
| `@dirijen/web-sdk/client` | Interface-C typed client, storage/layout helpers, browser plugin SDK |
| `@dirijen/web-sdk/client/hooks` / `client/hooks/*` | React responsive/layout hooks (kept separate so `@dirijen/web-sdk/client` stays React-free in non-UI tests) |
| `@dirijen/web-sdk/client/plugins/react` | React context bridge (`ClientPluginSdkProvider`, `useClientPluginSdk`) |
| `@dirijen/web-sdk/server` | Plugin server context, Hono/valibot helpers, hook pipeline, lifecycle/capability helpers |
| `@dirijen/web-sdk/dev` | Plugin bundler (`buildPlugin`) & UI AST linter (`lintPluginUi`) |

## Documentation

| Doc | What is in it |
|---|---|
| [`docs/00-index.md`](./docs/00-index.md) | Package index and subpath export map. |
| [`docs/01-plugin-architecture.md`](./docs/01-plugin-architecture.md) | Manifests, layers, load-order resolver, lifecycle FSM, capabilities, scoped SQLite access. |
| [`docs/02-server-sdk.md`](./docs/02-server-sdk.md) | `@dirijen/web-sdk/server`: `PluginServerContext`, lifecycle hooks, `ctx.scopedDb`, route mounting, `ServerHookPipeline`. |
| [`docs/03-client-sdk-and-ui.md`](./docs/03-client-sdk-and-ui.md) | `@dirijen/web-sdk/client` & `@dirijen/web-sdk/ui`: `ClientPluginSdk` (including `composer.loadPrompt`), `<Slot />`, `<Overridable />`, API ports, UI kit. |
| [`docs/04-display-ir-and-tooling.md`](./docs/04-display-ir-and-tooling.md) | Unified Display IR & `buildPlugin()` / `lintPluginUi()` / `create-plugin.mjs`. |
