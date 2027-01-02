# 03 — Client SDK & UI kit

Browser plugins run as bundled ESM modules loaded by `@dirijen/web` against the shared host module shim (`globalThis.__DIRIJEN_HOST__`), so React hooks, context providers, theme tokens, and registries are never duplicated.

## `ClientPluginSdk` (`src/client/plugins/sdk-types.ts`)

Each client plugin entrypoint (`export function activate(sdk: ClientPluginSdk)` or `export default { activate }` returning an optional cleanup callback) receives a scoped SDK that tracks every registration for automatic cleanup via `sdk.disposeAll()` on disable/unload. The host automatically wraps every rendered plugin `<Slot />`, `<Overridable />`, inspector panel, and overlay page inside `<PluginProvider sdk={sdk}>`, giving nested components immediate access via React hooks:

| Namespace | Methods / Purpose |
|---|---|
| `sdk.store` | Read-only reactive `HostStore` (`getState()`, `subscribe(listener)`) exposing `sessions`, `archivedSessions`, `workspaces`, `panes`, `adapters`, `attention`, `route`, `focus`, `connectionStatus`, `loading`, and `serverCwd` |
| `sdk.settings` | Reactive schema-validated plugin settings (`get()`, `update(partial)`, `subscribe(fn)`, `getSnapshot()`) backed by `/api/plugins/:id/settings` |
| `sdk.storage` | Capability-gated (`storage:kv`) client KV persistence (`get(key, scope?)`, `getSync(key, scope?)`, `load(key, scope?)`, `isLoaded(key, scope?)`, `set(key, value, scope?)`, `delete(key, scope?)`, `subscribe(key, scope, listener)`) backed by `/api/plugins/:id/kv` + `plugin.kv.updated` SSE |
| `sdk.display` | `adapter` (`DisplayAdapter`), `registerTranslator(translator)` (automatically passes `sdk` as the 3rd translator argument), `registerNodeRenderer(type, renderer, opts?)` (registers/overrides a display node renderer on the owning runtime, gated by `display:translate`) |
| `sdk.ui` | `slot(slotId, item)` (or `registerSlotItem`), `panel(registration)` (routes to `ExtensionPoints.inspectorPanel`), `wrap(targetId, wrapper, opts?)`, `replace(targetId, component, opts?)`, `disable(targetId, opts?)`, `registerComponentOverride` |
| `sdk.events` | `subscribe(listener)` over the host interface-C stream (only injected by hosts that own an event bus; dispose with the returned function). Items carry `stream: 'agent' \| 'runtime' \| 'plugin' \| 'pane'`; `pane.created` / `pane.updated` / `pane.deleted` frames describe saved panes, and `plugin.lifecycle` / `plugin.kv.updated` synchronize live state without polling |
| `sdk.api` | Optional host transport port: `call(request)` (or legacy `call(method, path, body?, asText?)`), `openSseStream(opts)`, and optional `openStream(path, opts?)` for plugin-owned server routes, reusing the host transport's auth/refresh/reconnect |
| `sdk.client` | Optional narrow per-domain interface-C role ports (`sessions`, `workspaces`, `panes`, `attention`, `files`, `git`, `adapters`, `coordination`, `system`, `attachments`) exposing only each domain's methods; raw transport calls stay on `sdk.api` |
| `sdk.scopes` | `active()`, `resolve(token, explicitScope?)`, `provide(token, scope, instance)` over the host hierarchical `ScopeTree` (`app -> workspace -> pane -> session -> textBuffer`) |
| `sdk.commands` | `register(def, opts?)`, `intercept(commandId, fn, opts?)`, `execute(commandId, args?, explicitScope?)`, `list()` |
| `sdk.keybindings` | `register({ id?, commandId, key, args?, allowInInput?, when?, priority? })` bound to the global `KeybindingRegistry` |
| `sdk.actions` | `contribute(spec, opts?)` targeting declarative `<ActionBar>` / `<ActionMenuItems>` locations (e.g., `composer.addMenu`, `composer.toolbar.left`, `composer.toolbar.right`, `sidebar.actions.menu`, `sidebar.footer.menu`, `session.item.menu`, `thread.header.menu`, `transcript.message.actions`, `files.row.menu`) |
| `sdk.composer` | `interceptSubmit(handler, opts?)`, `loadPrompt(text, opts?)` (`mode?: 'replace' \| 'append' \| 'send'`, `onBusy?: 'queue' \| 'steer'`, `scope?: ScopeSnapshot`; resolves `TextBufferCapabilityToken` via `ScopeTree` before active fallback) |
| `sdk.thread` | `addEventFolder({ id?, initial?, reduce })` (folds incoming SSE `StreamItem`s) |
| `sdk.sessions` | `extendFilter(fn, opts?)`, `extendSort(fn, opts?)` (integrated into the host session sidebar) |
| `sdk.theme` | `registerTheme(theme)`, `injectCssLayer(css, layerId?)` |
| `sdk.panes` | `registerTemplate(spec, opts?)` (routes through `ExtensionPoints.paneTemplate`) |
| `sdk.pages` | `register(spec, opts?)` (routes through `ExtensionPoints.overlayPage` for first-class top-level routes) |
| `sdk.extensions` | `contribute(pointOrId, input)` for any registered host or plugin `ExtensionPoint` |
| `sdk.disposeAll()` | Disposes every tracked registration in reverse order |

### React Context & Hooks (`@dirijen/web-sdk/client/plugins/react`)

- **`<PluginProvider sdk>` / `usePluginSdk()` / `usePluginContext()` / `useOptionalPluginSdk()`:** Provides or reads the active `ClientPluginSdk` without manual prop plumbing.
- **`<ScopeProvider scope={...}>` / `useScope()`:** Establishes a hierarchical `ScopeSnapshot` subtree in React and auto-registers DOM focus tracking for `ScopeTree`.
- **`useHostStore()` / `useHostStore(selector, isEqual?)`:** Subscribes a plugin component to the full `HostStore` snapshot or a selected slice via `useSyncExternalStore`.
- **`useExtensionContributions(pointOrId, context?)`:** Subscribes to sorted, predicate-filtered contributions on any `ExtensionPoint`.
- **`useProvideScopedCapability` / `useScopedCapability`:** Provides or resolves a scoped capability for the active/targeted `ScopeTree` scope.
- **`usePluginSettings()`:** Returns the optimistic `[settings, update]` tuple over `sdk.settings` (`update` maps to `sdk.settings.update`).
- **`usePluginStorage<T>(key, { scope?, defaultValue, normalize })`:** Returns `[value, setValue, { loading, remove }]` over `sdk.storage`; `normalize` (required) validates/migrates untrusted persisted JSON and returns `undefined` to fall back to `defaultValue`.

### Right-sidebar inspector & overlay pages

`sdk.ui.panel(...)` registers into `ExtensionPoints.inspectorPanel` (unified with built-in panels like Files/Changes/Overview/MCP/Logs), while `sdk.pages.register(...)` registers full-page surfaces on `ExtensionPoints.overlayPage` rendered cleanly at `/<page.route>` inside the host router. Both clean up automatically when a plugin disables or unloads.

**Overlay page height contract:** built-in document pages (`/gallery`, `/plugins`) stay document-scrollable, but every non-builtin plugin overlay page is wrapped by the host in a definite full-height region:

```html
<div data-slot="plugin-overlay-page" class="flex h-dvh min-h-0 flex-col overflow-hidden">…</div>
```

Plugin pages should either use `StandalonePageTemplate` with `layout="workbench"` (which also provides the `@container/workbench` query container, `h1`, `<main>`, skip link, and safe-area insets) or fill the wrapper with `h-full min-h-0`. Avoid document-scrolling roots for workbench surfaces: let the stage own the remaining height with `min-h-0 flex-1`.

Inspector panel bodies sit inside the host `InspectorPanelTemplate` body container (`flex min-h-0 flex-1 flex-col`, `@container/inspector`) and should not render a second page header; use a root with `min-h-0 flex-1` and `@container/workbench` so toolbar/stage rules follow the panel width rather than the viewport.

## Host routing

The host app addresses state by path, not by query string: `/session/<sessionId>` is one conversation, `/pane/<paneId>` is one saved pane (its members, template, slots, and split sizes all come from `GET /api/panes/:id`), `/plugins` and `/gallery` are built-in `overlayPage` routes, and plugins can register additional routes via `sdk.pages.register(...)`.

## UI Extensibility (`src/ui/runtime/` & `src/client/plugins/`)

- **`<ActionBar location="..." scope? ... />` & `<ActionMenuItems location="..." scope? />`:** Declarative host toolbars and dropdown menus rendering sorted `sdk.actions.contribute(...)` items and dispatching bound `CommandBus` commands on click.
- **`<Slot id="..." context={...} fallback={...} alwaysRender? />`:** Renders registered plugin slot items sorted by `order` ascending (tie-broken by `id`), filtered by `when?.(context)`. Returns `null` when empty unless `alwaysRender` is set or a static/context-aware `fallback` is supplied. Each plugin item renders inside `<PluginErrorBoundary>`.
- **Extension points (`ExtensionPoints`):** Built-in prompt-reference kinds are a single declarative table covering `file`, `directory`, `selection`, `git-diff`, `session`, `agent-session`, and `agent-profile`. The `review` kind (batched diff comments, `contracts/review-comments.ts`) is registered beside them through the same registry, and plugins can register additional kinds and UI surfaces. Component override precedence is `priority` descending, then shared plugin layer rank (`PLUGIN_LAYER_RANK`/`LAYER_RANK`/`pluginLayerRank`), then `pluginId`.
- **`defineSurface(id, Component)`:** How the host exposes its own regions: every prop flows to the component and nothing is added to the DOM until a plugin registers. See [05 — Plugin surfaces](./05-surfaces.md) for the catalog and protected ids.
- **`<Overridable id="..." props={...} fallback={(props) => <JSX />} />`:**
  - Composes overrides registered for `id` sorted by `priority` descending, then shared layer rank (`PLUGIN_LAYER_RANK`), then `pluginId`:
  - `mode: 'disable'` suppresses rendering (returns `null`).
  - `mode: 'replace'` substitutes the highest-priority replacement component.
  - `mode: 'wrap'` nests wrappers outermost-first; each wrapper receives `{ Original, ...props }` where `<Original {...nextProps} />` merges `nextProps` over the current ones and delegates to the next override down the chain, ultimately to the host fallback.
  - Wraps host `fallback(props)` inside a stable component (`override-chain.ts`) so inline arrow closures do not remount child overlays/dialogs on re-renders.
  - Isolates overrides in `<PluginErrorBoundary>` with a recovery card and host `Disable plugin` button (`setPluginUiHandlers`).

## Interface-C Client Runtime (`@dirijen/web-sdk/client`)

`@dirijen/web-sdk/client` is deliberately React-component-free so headless scripts and Bun tests can import the wire clients directly:

- **`api/` (`WireClient`):** Typed HTTP/SSE ports (`adapters`, `attachments`, `attention`, `auth`, `coordination`, `events`, `files`, `git`, `logs`, `panes`, `plugins`, `policy`, `sessions`, `system`, `workspaces`).
- **`runtime/`:** `createHttpTransport`, `WireError`, `describeError`, `createBrowserStorage`, `responsive` (`isCompactViewport`), `shell-layout` persistence.
- **`plugins/runtime.ts` (`createClientRuntime`):** Headless per-host container for host store, scopes, capability grants, settings/storage access, extension points, UI overrides/slots, display enhancers/node renderers, theme layers, errors, composer queues, motion, storage/transport ports, clock, and deterministic IDs. `ClientRuntimeProvider` / `useClientRuntime()` / `useOptionalClientRuntime()` from `@dirijen/web-sdk/client/plugins/react` inject one runtime per React host; `createClientRuntime({ displayNodeRenderers })` accepts initial node renderers and `dispose()` releases runtime-owned listeners/registrations without touching other runtimes.
- **`hooks/*` (`@dirijen/web-sdk/client/hooks` / `@dirijen/web-sdk/client/hooks/*`):** React hooks (`useCompactViewport`, `useTouchOrCompact`, `useContainerSplit`, `useKeyboardCollapseViewport`, `useShellLayout`, `useVisualViewportSync`).

## UI Kit (`@dirijen/web-sdk/ui`)

Exports the shared Dirijen design system:

- **Atoms (`src/ui/components/ui/`):** the live primitives — `Alert`, `Badge`, `Button`, `Card`, `Checkbox`, `Collapsible` (also exporting `AnimatedCollapsibleContent`), `Dialog`, `DirijenMark`, `DropdownMenu`, `Input`, `Kbd`, `Label`, `LiveAppear`, `Popover`, `RadioGroup`, `ScrollArea`, `Select`, `Separator`, `Sheet`, `Skeleton`, `Spinner`, `SvgCanvas`, `Switch`, `Tabs`, `Textarea`, `Toast`, `Tooltip`.
- **Transcript motion primitives:** `AnimatedCollapsibleContent` animates disclosure open/close with `240ms`/`--ease-decel` on open and `--duration-normal`/`--ease-standard` (`180ms`) on close (initial open renders static; closing unmounts after the transition, or immediately when motion is off). `LiveAppear` supports `variant="block"` (`8px`/`280ms` glide via `--duration-enter`/`--ease-decel`) and `variant="stream"` (`4px`/`220ms` fade for streaming Markdown blocks), claims `appearKey` only once when `live` becomes `true` (including `false -> true` transitions after mount), and suppresses replays across virtualized remounts. Both gate on the host's persisted `html[data-animations="off"]` setting (`dirijen-web:animations`) and OS `prefers-reduced-motion` via the exported `useMotionEnabled()` hook, reacting live to either change. Shared classes/keyframes (`ui-collapsible-animated`, `ui-live-enter`, `ui-stream-enter`, `ui-text-shimmer`, `ui-thinking-breathe`, `ui-thinking-preview-mask`, `ui-status-swap`, `ui-progress-sheen`, `ui-media-fade`) live in host `globals.css` (global reset) and as tree-shaken Tailwind `@utility`/`@theme` entries in `styles/plugin-tokens.css` (each utility gates itself), so both `html[data-animations="off"]` and `prefers-reduced-motion` disable them and render `ui-text-shimmer` as solid `muted-foreground`. `ui-status-swap` uses an opacity-only cross-fade to avoid jarring scale pops.
- **Canonical tool presentation & media contracts:** `@dirijen/web-sdk` re-exports `ToolActivity`, `ToolContent`, `ToolMediaRef`, `ToolOperation`, `TOOL_OPERATIONS`, and `mergeToolActivity` from `@dirijen/protocol`. The host selects operation-specific bodies from canonical `activity.operation` and only falls back to legacy vendor heuristics when `block.activity` is absent. Media content is always a `ToolMediaRef` served from the auth-protected immutable route `/api/media/:id`; `ToolMediaGallery` renders thumbnails + a native-dialog lightbox with broken-image/loading states, and workspace image reads fall back to the session file download URL when no media ref exists.
- **Molecules (`src/ui/components/`):** `ChoiceChipGroup`, `CopyButton`, `EmptyState`, `FactList`, `Field` (`useFieldControl`), `IconButton`, `InspectorSection`, `ListFrame`, `LoadingState`, `MediaFrame`, `MediaStage`, `OptionListItem`, `PaneHeading`, `PanelHeaderBar`, `SearchInput`, `SegmentedControl`, `StandalonePageTemplate`, `StatusBadge` (+ `StatusDot`, `StatusGlyph`, `StatusTone`, `sessionTone`), `WorkbenchAlert`, `WorkbenchMetaBar`, `WorkbenchToolbar`.
- **Remote workbench contract:** `StandalonePageTemplate` supports `layout: 'document' | 'workbench'` (workbench pins `h-dvh min-h-0 overflow-hidden`, adds `@container/workbench`, a toolbar slot, an `alert` slot, a skip link, and `<main>`). Set `headerMode="inline"` to merge Back, `headerContent`, `actions`, and an optional collapsible `sidePanel` toggle into one 52 px `data-slot="workbench-toolbar"` header with an accessible `sr-only` `h1`; when `sidePanel` is supplied (controlled via `sidePanelOpen` / `onSidePanelOpenChange` or uncontrolled defaulting closed), the template renders `<aside data-slot="workbench-side-panel">` beside `<main>` on `>= 640px` containers and overlays it from the right edge on narrower widths. `headerMode="stacked"` (default) keeps the existing two-row header + `toolbar` slot. `WorkbenchToolbar` lays out leading/primary/actions as one row at `>= 640px` of the workbench container and stacks session/action rows below that (driven by the named container, not viewport `compact:` rules). `WorkbenchMetaBar` is the `min-h-9` metadata strip, `MediaStage` is the `bg-muted/20` pedestal with a shared hint badge slot, `MediaFrame` attaches the host previewer frame (`rounded-lg border border-border bg-background shadow-elev-1`) to the media child, and `WorkbenchAlert` is the single prioritized compact alert region.
- **Shared organisms (`src/ui/components/composed/`):** `AttachmentStrip`, `FolderBrowser`, `SchemaSettingsForm`, `ToastProvider` (`useToast`).
- **Utilities:** `@dirijen/web-sdk/ui/utils` (`cn`, `resolvePortalContainer`) and `@dirijen/web-sdk/ui/format` (`shortPath`, `folderName`, `formatRelativeTime`, `deriveTitleFromText`, `copyToClipboard`).
