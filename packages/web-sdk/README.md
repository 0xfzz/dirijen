# `@dirijen/web-sdk`

Shared contracts, plugin lifecycle/runtime APIs, generalized extension primitives (`ExtensionPoint`, `ScopeTree`, `CommandBus`, `HostStore`, `ActionMenuItems`/`ActionBar`, reactive `PluginStorage`), the Unified Display IR, canonical tool display/media contracts, and the reusable UI kit & client ports shared by `@dirijen/web` and external Dirijen plugins (dependency inversion).

## Package Layout

```
packages/web-sdk/
├─ package.json         public subpath exports (never deep-import internals)
├─ tsconfig.json
├─ docs/                reference manual ([`00-index.md`](./docs/00-index.md))
├─ scripts/
│  ├─ create-adapter.mjs scaffold CLI (`bun run adapter:create` from repo root)
│  ├─ dev-adapter.mjs   adapter dev validation/watch CLI (`bun run adapter:dev`)
│  ├─ create-plugin.mjs scaffold CLI (`bun run plugin:create` from repo root)
│  └─ dev-plugin.mjs    dev watch/rebuild + live host reload CLI (`bun run plugin:dev`)
├─ template/            starter TSX/TS plugin template copied by `create-plugin.mjs`
├─ test/                unit tests (`bun run typecheck && bun test test/*.test.ts`)
└─ src/
   ├─ index.ts          isomorphic contracts, Display IR types, manifest vocabulary, `createExtensionPoint`
   ├─ adapters/         adapter manifest schema and helpers
   ├─ contracts/        shared wire & domain types (`api.ts`, `plugins.ts`, `adapters.ts`, `attachments.ts`, `coordination.ts`, `coordination-mentions.ts`, `file-kind.ts`, `git-types.ts`, `prompt-block.ts`, `prompt-reference.ts`, `prompt-reference-kinds.ts`, `slot-context.ts`, `version.ts`, `vocabularies.ts`)
   ├─ shared/           `ExtensionPoint` registry (`extension-registry.ts`), `HttpError`, settings validation
   ├─ display/          Display IR types & translator adapter registry
   ├─ plugins/          manifest schema + shared manifest reader, plugin API/asset path helpers, protected-route registry, trust policy, lifecycle FSM/guards, topological load-order resolver
   ├─ server/           Bun/Hono plugin server context, `ctx.log`, `ServerHookPipeline` / `executeHookedOperation`, HTTP errors, settings, SSE
   ├─ dev/              `buildPlugin()` / `watchPlugin()` (standalone Tailwind v4 CSS + `__DIRIJEN_HOST__` shim + `@layer`) and `lintPluginUi()`
   ├─ client/
   │  ├─ api/           segmented interface-C HTTP/SSE API ports (`coordination.ts`, `panes.ts`, `plugins.ts`, `sessions.ts`, `workspaces.ts`, ...)
   │  ├─ hooks/         React viewport & layout hooks (`@dirijen/web-sdk/client/hooks`, `@dirijen/web-sdk/client/hooks/*`)
   │  ├─ plugins/       `ClientPluginSdk`, `ExtensionPoints`, `ScopeTree`, `CommandBus`, `KeybindingRegistry`, `ActionContribution`, `HostStore`, `PluginStorage`
   │  └─ runtime/       transport, error formatting, storage, viewport & shell layout persistence
   └─ ui/
      ├─ components/    17 molecules/composites + `composed/` organisms + `ui/` (27 primitive files)
      ├─ lib/           `utils.ts` (`cn`, `resolvePortalContainer`), `format.ts`, `control-classes.ts`, `schema-validation.ts`, `typography.ts`
      ├─ styles/        `plugin-tokens.css` (standalone `@theme`, variant & shared utility mappings for external plugin CSS builds)
      └─ runtime/       `DisplayRenderer`, `<Slot />`, `<Overridable />`, `<ActionBar />`, `<ActionMenuItems />`, `<ScopeProvider />`, `PluginErrorBoundary`
```

## Subpaths

| Subpath | Contents |
|---|---|
| `@dirijen/web-sdk` | Isomorphic wire contracts, Display IR types, plugin manifest helpers, `createExtensionPoint` |
| `@dirijen/web-sdk/adapters` | Adapter-harness manifest schema, validation, and `ADAPTER_SOURCE_RANK` discovery precedence |
| `@dirijen/web-sdk/contracts` | Shared interface-C API, plugin DTOs, **adapter control-plane DTOs** (`adapters.ts`), file-kind, git, and prompt-reference types |
| `@dirijen/web-sdk/display` | Display IR + adapter registry |
| `@dirijen/web-sdk/ui` | shadcn primitives, shared UI composites, `<Slot />`, `<Overridable />`, `<ActionBar />`, `<ActionMenuItems />`, `<ScopeProvider />`, `DisplayRenderer` |
| `@dirijen/web-sdk/ui/utils` | `cn()` and portal helpers |
| `@dirijen/web-sdk/ui/format` | Path, time, and clipboard formatting helpers |
| `@dirijen/web-sdk/styles/plugin-tokens.css` | Standalone Tailwind v4 theme, breakpoint, variant & shared utility contract imported by external plugin CSS builds |
| `@dirijen/web-sdk/plugins` | Plugin manifest schema, trust helpers, lifecycle FSM, and dependency-order resolver |
| `@dirijen/web-sdk/client` | Interface-C typed client, storage/layout helpers, browser plugin SDK, `ExtensionPoints`, scope/command runtimes (`createScopeRuntime`, `createCommandRuntime`), `HostStore` |
| `@dirijen/web-sdk/client/hooks` / `client/hooks/*` | React responsive/layout hooks (kept separate so `@dirijen/web-sdk/client` stays React-free in non-UI tests) |
| `@dirijen/web-sdk/client/runtime/responsive` | React-free viewport breakpoint constants and media queries |
| `@dirijen/web-sdk/client/plugins/react` | React hooks & context bridges (`PluginProvider`, `usePluginSdk`, `usePluginContext`, `ScopeProvider`, `useScope`, `useHostStore`, `useProvideScopedCapability`, `useScopedCapability`, `useExtensionContributions`, `usePluginSettings`, `usePluginStorage`, `ClientRuntimeProvider`, `useClientRuntime`, `useOptionalClientRuntime`) |
| `@dirijen/web-sdk/server` | Plugin server context, manifest reader, path/protected-route helpers, Hono/valibot helpers + shared wire-error serializer, typed hook/operation pipeline, lifecycle/capability guards |
| `@dirijen/web-sdk/dev` | Standalone plugin bundler (`buildPlugin`, `watchPlugin` using the shared manifest reader) & UI AST linter (`lintPluginUi`) |

## Harness control plane (interface C, additive)

A harness is a *package*, so "which harnesses can this host run?" is a resource, not a
compile-time list. `contracts/adapters.ts` types that resource without touching the
protocol's view of an adapter:

| Type | Meaning |
|---|---|
| `DecoratedAdapterInfo` | `AdapterInfo` plus the host-resolved `iconUrls` (`light`/`dark`) a UI renders directly. |
| `ManagedAdapterSnapshot` | One managed harness: `status` (`active`/`disabled`/`error`), `enabled`, `source`, `sourcePath`, `settings`, `settingsSchema`, `probe`, and `adapterInfo` when it actually loaded. A broken harness is representable instead of vanishing. |
| `AdapterInstallRequest` / `AdapterInstallPreview` / `AdapterInstallResponse` | Install a directory, a single module, or a package specifier — `preview: true` validates and probes *before* anything is written. `restartRequired` is always `false`. |
| `AdapterToggleResponse` | The snapshot after enable/disable/reload/probe/settings. |

`client/api/adapters.ts` exposes those as one `AdapterApi` port (`adapters`, `managedAdapters`,
`previewAdapter`, `installAdapter`, `enableAdapter`, `disableAdapter`, `reloadAdapter`,
`probeAdapter`, `updateAdapterSettings`, `uninstallAdapter`) alongside the read methods
(`adapter`, `adapterModels`, `adapterNative`, `adapterLogin`). A host that does not
implement the control plane simply omits the routes; the client port stays the same.

Two UI pieces are shared by plugins and harnesses rather than duplicated:
`<SchemaSettingsForm />` (`ui/components/schema-settings-form.tsx`) renders any
object-shaped settings schema, and `<Slot />` / `<Overridable />` wrap the whole
Settings → Harnesses page so a plugin can extend or replace it.

## Documentation

| Doc | What is in it |
|---|---|
| [`docs/00-index.md`](./docs/00-index.md) | Package index and subpath export map. |
| [`docs/01-plugin-architecture.md`](./docs/01-plugin-architecture.md) | Manifests, layers, domain capability aliases, load-order resolver, lifecycle FSM, scoped SQLite access, and generalized extension model. |
| [`docs/02-server-sdk.md`](./docs/02-server-sdk.md) | `@dirijen/web-sdk/server`: `PluginServerContext`, `ctx.log`, `ctx.services.transcriptMarkdown.registerFormatter`, `HookPayloadMap`, `executeHookedOperation`. |
| [`docs/03-client-sdk-and-ui.md`](./docs/03-client-sdk-and-ui.md) | `@dirijen/web-sdk/client` & `@dirijen/web-sdk/ui`: `ClientPluginSdk`, `ExtensionPoints`, `ScopeTree`, `CommandBus`, `HostStore`, `ActionMenuItems`/`ActionBar`, reactive `sdk.storage`/`sdk.settings`, UI kit. |
| [`docs/04-display-ir-and-tooling.md`](./docs/04-display-ir-and-tooling.md) | Unified Display IR & `buildPlugin()` / `watchPlugin()` / `lintPluginUi()` / `create-plugin.mjs` / `dev-plugin.mjs`. |
