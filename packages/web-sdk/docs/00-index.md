# `@dirijen/web-sdk` — documentation

Reference manual for the shared contract surface, plugin lifecycle, server/client SDKs, Unified Display IR, UI kit, and build tooling in `@dirijen/web-sdk`. For package overview and exports, see [README.md](../README.md); for the host runtime, see [`@dirijen/web`](../../web/docs/00-index.md).

| Doc | What is in it |
|---|---|
| [01 — Plugin architecture](./01-plugin-architecture.md) | Dependency inversion, `DirijenPluginManifest`, layers (`LAYER_RANK`), load-order resolver (`resolvePluginOrder`), 11-state FSM (`PluginLifecycleManager`), capabilities, and scoped SQLite DB (`PluginScopedDb`). |
| [02 — Server SDK](./02-server-sdk.md) | `@dirijen/web-sdk/server`: `PluginServerContext`, `onLoad`/`onStart`/`onStop`/`onSettingsChange`, route mounting & overrides, valibot `v`, 55 built-in hooks (`ServerHookPipeline`), events, harness providers, and HTTP errors. |
| [03 — Client SDK & UI kit](./03-client-sdk-and-ui.md) | `@dirijen/web-sdk/client` & `@dirijen/web-sdk/ui`: `ClientPluginSdk`, `<Slot />`, `<Overridable />` + `Original` chain, `PluginErrorBoundary`, FFA hooks, segmented interface-C API ports, and UI primitives/composites. |
| [04 — Display IR & tooling](./04-display-ir-and-tooling.md) | `@dirijen/web-sdk/display` (`DisplayUnit`, `DisplayNode`, `DisplayTranslator`, `DisplayAdapter`, `DisplayRenderer`) & `@dirijen/web-sdk/dev` (`create-plugin.mjs`, `buildPlugin`, `lintPluginUi`). |

## Package Export Map

| Entrypoint | Target | React-free? |
|---|---|---|
| `@dirijen/web-sdk` | `src/index.ts` | Yes (isomorphic contracts, Display IR types, manifest helpers) |
| `@dirijen/web-sdk/display` | `src/display/index.ts` | Yes (`DisplayAdapter`, `orderTranslators`, IR types) |
| `@dirijen/web-sdk/ui` | `src/ui/index.ts` | No (shadcn primitives, shared composites, `<Slot />`, `<Overridable />`, `DisplayRenderer`) |
| `@dirijen/web-sdk/ui/utils` | `src/ui/lib/utils.ts` | DOM helper (`cn`, `resolvePortalContainer`) |
| `@dirijen/web-sdk/ui/format` | `src/ui/lib/format.ts` | Yes (path, relative-time, title, clipboard helpers) |
| `@dirijen/web-sdk/plugins` | `src/plugins/index.ts` | Yes (manifest schema, lifecycle FSM, resolver) |
| `@dirijen/web-sdk/client` | `src/client/index.ts` | Yes (interface-C API ports, storage, layout, plugin SDK/registries) |
| `@dirijen/web-sdk/client/hooks` / `/*` | `src/client/hooks/*.ts` | No (React layout & viewport hooks) |
| `@dirijen/web-sdk/client/plugins/react` | `src/client/plugins/react-context.ts` | No (React context bridge for `ClientPluginSdk`) |
| `@dirijen/web-sdk/server` | `src/server/index.ts` | Yes (Node/Hono server context, lifecycle FSM, resolver, hooks, valibot `v`) |
| `@dirijen/web-sdk/dev` | `src/dev/index.ts` | Yes (`Bun.build` / `esbuild` plugin bundler & AST UI linter) |
