# `@dirijen/web-sdk` — documentation

Reference manual for the shared contract surface, plugin lifecycle, generalized extension primitives, server/client SDKs, Unified Display IR, UI kit, and build tooling in `@dirijen/web-sdk`. For package overview and exports, see [README.md](../README.md); for the host runtime, see [`@dirijen/web`](../../web/docs/00-index.md).

| Doc | What is in it |
|---|---|
| [01 — Plugin architecture](./01-plugin-architecture.md) | Dependency inversion, `DirijenPluginManifest`, layers (`LAYER_RANK`), load-order resolver (`resolvePluginOrder`), 11-state FSM (`PluginLifecycleManager`), domain capability aliases (`ui:contribute`, `commands:register`, `storage:kv`), scoped SQLite DB (`PluginScopedDb`), and self-hosted `ExtensionPoint` architecture. |
| [02 — Server SDK](./02-server-sdk.md) | `@dirijen/web-sdk/server`: `PluginServerContext`, `ctx.log`, `onLoad`/`onStart`/`onStop`/`onSettingsChange`, route mounting & overrides, valibot `v`, `HookPayloadMap` + `executeHookedOperation`, extensible `transcriptMarkdown.registerFormatter`, events, harness providers, and HTTP errors. |
| [03 — Client SDK & UI kit](./03-client-sdk-and-ui.md) | `@dirijen/web-sdk/client`, `client/plugins/react`, & `@dirijen/web-sdk/ui`: `ClientPluginSdk`, `ExtensionPoints`, `ScopeTree` (`ScopeProvider`, `ScopedCapabilityRegistry`), `HostStore` (`useHostStore`), `CommandBus` & `KeybindingRegistry`, `<ActionBar>` / `<ActionMenuItems>`, reactive `sdk.settings` & `sdk.storage` (`usePluginStorage`), `<Slot />`, `<Overridable />`, API ports, and UI kit. |
| [04 — Display IR & tooling](./04-display-ir-and-tooling.md) | `@dirijen/web-sdk/display` (`DisplayUnit`, `DisplayNode`, `DisplayTranslator`, `DisplayAdapter`, `DisplayRenderer`) & `@dirijen/web-sdk/dev` (`create-plugin.mjs`, `dev-plugin.mjs`, `buildPlugin` standalone Tailwind CSS compilation, `watchPlugin`, precision `lintPluginUi`). |
| [05 — Plugin surfaces](./05-surfaces.md) | How a plugin wraps, replaces or disables a region of the web UI: tiers, protected surfaces, and the full catalog. |

## Package Export Map

| Entrypoint | Target | React-free? |
|---|---|---|
| `@dirijen/web-sdk` | `src/index.ts` | Yes (isomorphic contracts, Display IR types, manifest helpers, `createExtensionPoint`) |
| `@dirijen/web-sdk/adapters` | `src/adapters/manifest.ts` | Yes (adapter-harness manifest schema, validation, `ADAPTER_SOURCE_RANK`) |
| `@dirijen/web-sdk/contracts` | `src/contracts/index.ts` | Yes (shared interface-C and plugin control DTOs) |
| `@dirijen/web-sdk/display` | `src/display/index.ts` | Yes (`DisplayAdapter`, `orderTranslators`, IR types) |
| `@dirijen/web-sdk/ui` | `src/ui/index.ts` | No (shadcn primitives, shared composites, `<Slot />`, `<Overridable />`, `defineSurface`, `<ActionBar />`, `<ActionMenuItems />`, `<ScopeProvider />`, `DisplayRenderer`) |
| `@dirijen/web-sdk/ui/utils` | `src/ui/lib/utils.ts` | DOM helper (`cn`, `resolvePortalContainer`) |
| `@dirijen/web-sdk/ui/format` | `src/ui/lib/format.ts` | Yes (path, relative-time, title, clipboard helpers) |
| `@dirijen/web-sdk/styles/plugin-tokens.css` | `src/ui/styles/plugin-tokens.css` | CSS only (shared Tailwind v4 `@theme`, custom variants + tree-shaken shared utilities) |
| `@dirijen/web-sdk/plugins` | `src/plugins/index.ts` | Yes (manifest schema, trust grants, lifecycle FSM, resolver) |
| `@dirijen/web-sdk/client` | `src/client/index.ts` | Yes (interface-C API ports, storage, layout, plugin SDK, `ExtensionPoints`, `ScopeTree`, `CommandBus`, `HostStore`) |
| `@dirijen/web-sdk/client/hooks` / `/*` | `src/client/hooks/*.ts` | No (React layout & viewport hooks) |
| `@dirijen/web-sdk/client/runtime/responsive` | `src/client/runtime/responsive.ts` | Yes (viewport breakpoint constants & media queries) |
| `@dirijen/web-sdk/client/plugins/react` | `src/client/plugins/react-context.ts` | No (`PluginProvider`, `usePluginSdk`, `usePluginContext`, `useOptionalPluginSdk`, `ScopeProvider`, `useScope`, `useHostStore`, `useProvideScopedCapability`, `useScopedCapability`, `useExtensionContributions`, `usePluginSettings`, `usePluginStorage`, `ClientRuntimeProvider`, `useClientRuntime`, `useOptionalClientRuntime`) |
| `@dirijen/web-sdk/server` | `src/server/index.ts` | Yes (Bun/Hono server context, lifecycle FSM, resolver, typed hooks / `executeHookedOperation`, valibot `v`) |
| `@dirijen/web-sdk/dev` | `src/dev/index.ts` | Yes (`Bun.build` bundler, Tailwind compilation, `watchPlugin`, AST UI linter) |
