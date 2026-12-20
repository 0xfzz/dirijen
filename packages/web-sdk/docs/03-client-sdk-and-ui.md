# 03 — Client SDK & UI kit

Browser plugins run as bundled ESM modules loaded by `@dirijen/web` against the shared host module shim (`globalThis.__DIRIJEN_HOST__`), so React hooks, context providers, theme tokens, and registries are never duplicated.

## `ClientPluginSdk` (`src/client/plugins/context.ts`)

Each client plugin entrypoint (`export function activate(sdk: ClientPluginSdk)` or `export default { activate }` returning an optional cleanup callback) receives a scoped SDK that tracks every registration for automatic cleanup via `sdk.disposeAll()` on disable/unload. The host automatically wraps every rendered plugin `<Slot />`, `<Overridable />`, inspector panel, and overlay page inside `<PluginProvider sdk={sdk}>`, giving nested components immediate access via React hooks:

| Namespace | Methods / Purpose |
|---|---|
| `sdk.store` | Read-only reactive `HostStore` snapshots (`getSnapshot()`, `subscribe(listener)`) exposing `route`, `focusedScope`, `sessions`, `workspaces`, `panes`, `pendingAttention`, `activePane` |
| `sdk.settings` | Reactive schema-validated plugin settings (`get()`, `patch(partial)`, `subscribe(fn)`) backed by `/api/plugins/:id/settings` |
| `sdk.storage` | Capability-gated (`storage:kv`) client KV persistence (`get(key, scope?)`, `set(key, val, scope?)`, `delete(key, scope?)`, `subscribe(fn, scope?)`) backed by `/api/plugins/:id/kv` + `plugin.kv.updated` SSE |
| `sdk.display` | `adapter` (`DisplayAdapter`), `registerTranslator(translator)` (automatically passes `sdk` as the 3rd translator argument) |
| `sdk.ui` | `slot(slotId, item)` (or `registerSlotItem`), `panel(registration)` (routes to `ExtensionPoints.inspectorPanel`), `wrap(targetId, wrapper, opts?)`, `replace(targetId, component, opts?)`, `disable(targetId, opts?)`, `registerComponentOverride` |
| `sdk.events` | `subscribe(listener)` over the host interface-C stream (only injected by hosts that own an event bus; dispose with the returned function). Items carry `stream: 'agent' \| 'runtime' \| 'plugin' \| 'pane'`; `pane.created` / `pane.updated` / `pane.deleted` frames describe saved panes, and `plugin.lifecycle` / `plugin.kv.updated` synchronize live state without polling |
| `sdk.api` | `call(method, path, body?)` and `openSseStream(opts)` for plugin-owned server routes, reusing the host transport's auth/refresh/reconnect |
| `sdk.client` | Typed interface-C domain slices (`sessions`, `workspaces`, `panes`, `attention`, `files`, `git`, `adapters`, `system`) backed by the host `WireClient` |
| `sdk.scopes` | `active()`, `resolve(token, explicitScope?)`, `provide(token, scope, instance)` over the host hierarchical `ScopeTree` (`app -> workspace -> pane -> session -> textBuffer`) |
| `sdk.commands` | `register(def, opts?)`, `intercept(commandId, fn, opts?)`, `execute(commandId, args?, explicitScope?)`, `list()` |
| `sdk.keybindings` | `register({ commandId, keys, when?, order? })` bound to the global `KeybindingRegistry` |
| `sdk.actions` | `contribute(spec, opts?)` targeting declarative `<ActionBar>` / `<ActionMenuItems>` locations (e.g., `composer.addMenu`, `composer.toolbar.left`, `composer.toolbar.right`, `sidebar.actions.menu`, `sidebar.footer.menu`, `session.item.menu`, `thread.header.menu`) |
| `sdk.composer` | `interceptSubmit(handler, opts?)`, `loadPrompt(text, opts?)` (`mode?: 'replace' \| 'append' \| 'send'`, `onBusy?: 'queue' \| 'steer'`, `scope?: ScopeSnapshot`; resolves `TextBufferCapabilityToken` via `ScopeTree` before active fallback) |
| `sdk.thread` | `addEventFolder({ id?, initial?, reduce })` (folds incoming SSE `StreamItem`s) |
| `sdk.sessions` | `extendFilter(fn, opts?)`, `extendSort(fn, opts?)` (integrated into the host session sidebar) |
| `sdk.theme` | `registerTheme(theme)`, `injectCssLayer(css, layerId?)` |
| `sdk.panes` | `registerTemplate(spec, opts?)` (routes through `ExtensionPoints.paneTemplate`) |
| `sdk.pages` | `register(spec, opts?)` (routes through `ExtensionPoints.overlayPage` for first-class top-level routes) |
| `sdk.extensions` | `contribute(pointOrId, input)` for any registered host or plugin `ExtensionPoint` |
| `sdk.disposeAll()` | Disposes every tracked registration in reverse order |

### React Context & Hooks (`@dirijen/web-sdk/client/plugins/react`)

- **`<PluginProvider sdk>` / `usePluginSdk()`:** Provides the active `ClientPluginSdk` without manual prop plumbing.
- **`<ScopeProvider scope={...}>` / `useScope()`:** Establishes a hierarchical `ScopeSnapshot` subtree in React and auto-registers DOM focus tracking for `ScopeTree`.
- **`useHostStore(selector)` / `useHostStoreSlice(selector)`:** Subscribes a plugin component selectively to `HostStore` state.
- **`useExtensionContributions(pointOrId, context?)`:** Subscribes to sorted, predicate-filtered contributions on any `ExtensionPoint`.
- **`usePluginSettings<T>()` & `usePluginStorage<T>(key, { scope?, defaultValue, normalize? })`:** Optimistic, SSE-synchronized React state hooks over `sdk.settings` and `sdk.storage`.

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
- **`<Slot id="..." context={...} fallback={...} alwaysRender? />`:** Renders registered plugin slot items sorted by `order` ascending (tie-broken by `id`), filtered by `when?.(context)`. Returns `null` when empty unless `alwaysRender` is set or `fallback` is supplied. Each plugin item renders inside `<PluginErrorBoundary>`.
- **`<Overridable id="..." props={...} fallback={(props) => <JSX />} />`:**
  - Composes overrides registered for `id` sorted by `priority` descending (tie-broken by `pluginId`):
  - `mode: 'disable'` suppresses rendering (returns `null`).
  - `mode: 'replace'` substitutes the highest-priority replacement component.
  - `mode: 'wrap'` nests wrappers outermost-first; each wrapper receives `{ Original, ...props }` where `<Original {...nextProps} />` delegates to the next override down the chain and ultimately to the host fallback.
  - Wraps host `fallback(props)` inside a stable `OverridableFallbackHost` so inline arrow closures do not remount child overlays/dialogs on re-renders.
  - Isolates overrides in `<PluginErrorBoundary>` with a recovery card and host `Disable plugin` button (`setPluginUiHandlers`).

## Interface-C Client Runtime (`@dirijen/web-sdk/client`)

`@dirijen/web-sdk/client` is deliberately React-component-free so headless scripts and Bun tests can import the wire clients directly:

- **`api/` (`WireClient`):** Typed HTTP/SSE ports (`adapters`, `attachments`, `attention`, `auth`, `coordination`, `events`, `files`, `git`, `logs`, `panes`, `plugins`, `policy`, `sessions`, `system`, `workspaces`).
- **`runtime/`:** `createHttpTransport`, `WireError`, `describeError`, `createBrowserStorage`, `responsive` (`isCompactViewport`), `shell-layout` persistence.
- **`hooks/*` (`@dirijen/web-sdk/client/hooks` / `@dirijen/web-sdk/client/hooks/*`):** React hooks (`useCompactViewport`, `useTouchOrCompact`, `useContainerSplit`, `useKeyboardCollapseViewport`, `useShellLayout`, `useVisualViewportSync`).

## UI Kit (`@dirijen/web-sdk/ui`)

Exports the shared Dirijen design system:

- **Atoms — 24 primitives (`src/ui/components/ui/`):** `Alert`, `Badge`, `Button`, `Card`, `Checkbox`, `Collapsible`, `Dialog`, `DropdownMenu`, `Input`, `Kbd`, `Label`, `Popover`, `RadioGroup`, `ScrollArea`, `Select`, `Separator`, `Sheet`, `Skeleton`, `SvgCanvas`, `Switch`, `Tabs`, `Textarea`, `Toast`, `Tooltip`. (`AgentAvatar` keeps a compatibility re-export shim here; its implementation is a shared organism.)
- **Molecules (`src/ui/components/`):** `ChoiceChips`, `CopyButton`, `EmptyState`, `FactList`, `Field`, `IconButton`, `ListFrame`, `MediaFrame`, `MediaStage`, `OptionListItem`, `PaneHeading`, `SearchInput`, `SegmentedControl`, `StandalonePageTemplate`, `StatusBadge` (+ `StatusDot`, `StatusGlyph`, `StatusTone`), `WorkbenchAlert`, `WorkbenchMetaBar`, `WorkbenchToolbar`.
- **Remote workbench contract:** `StandalonePageTemplate` supports `layout: 'document' | 'workbench'` (workbench pins `h-dvh min-h-0 overflow-hidden`, adds `@container/workbench`, a toolbar slot, skip link, and `<main>`). `WorkbenchToolbar` lays out leading/primary/actions as one row at `>= 640px` of the workbench container and stacks session/action rows below that (driven by the named container, not viewport `compact:` rules). `WorkbenchMetaBar` is the `min-h-9` metadata strip, `MediaStage` is the `bg-muted/20` pedestal with a shared hint badge slot, `MediaFrame` attaches the host previewer frame (`rounded-lg border border-border bg-background shadow-elev-1`) to the media child, and `WorkbenchAlert` is the single prioritized compact alert region.
- **Shared organisms (`src/ui/components/composed/`):** `AgentAvatar`, `AttachmentStrip`, `FolderBrowser`, `SchemaSettingsForm`, `ToastProvider` (`useToast`).
- **Utilities:** `@dirijen/web-sdk/ui/utils` (`cn`, `resolvePortalContainer`) and `@dirijen/web-sdk/ui/format` (`shortPath`, `folderName`, `formatRelativeTime`, `deriveTitleFromText`, `copyToClipboard`).
