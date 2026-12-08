# 03 — Client SDK & UI kit

Browser plugins run as bundled ESM modules loaded by `@dirijen/web` against the shared host module shim (`globalThis.__DIRIJEN_HOST__`), so React hooks, context providers, theme tokens, and registries are never duplicated.

## `ClientPluginSdk` (`src/client/plugins/context.ts`)

Each client plugin entrypoint (`export function activate(sdk: ClientPluginSdk)` or `export default { activate }` returning an optional cleanup callback) receives a scoped SDK that tracks every registration for automatic cleanup via `sdk.disposeAll()` on disable/unload:

| Namespace | Methods |
|---|---|
| `sdk.display` | `adapter` (`DisplayAdapter`), `registerTranslator(translator)` (automatically passes `sdk` as the 3rd translator argument) |
| `sdk.ui` | `slot(slotId, item)` (or `registerSlotItem`), `panel(registration)` (right-sidebar inspector panel, kept live by the host), `wrap(targetId, wrapper, opts?)`, `replace(targetId, component, opts?)`, `disable(targetId, opts?)`, `registerComponentOverride` |
| `sdk.events` | `subscribe(listener)` over the host interface-C stream (only injected by hosts that own an event bus; dispose with the returned function). Items carry `stream: 'agent' | 'runtime' | 'plugin' | 'pane'`; `pane.created` / `pane.updated` / `pane.deleted` frames are live-only (no replay cursor) and describe saved panes, e.g. `{ paneId, event: { type, pane } }` |
| `sdk.api` | `call(method, path, body?)` and `openSseStream(opts)` for plugin-owned server routes, reusing the host transport's auth/refresh/reconnect (only injected by hosts that expose the wire client) |
| `sdk.composer` | `interceptSubmit(handler, opts?)` (modify text/attachments/references or cancel before submit), `loadPrompt(text, opts?)` (`mode?: 'replace' \| 'append' \| 'send'`, `onBusy?: 'queue' \| 'steer'`; requires `'composer:providers'`) |
| `sdk.thread` | `addEventFolder({ id?, initial?, reduce })` (folds incoming SSE `StreamItem`s) |
| `sdk.sessions` | `extendFilter(fn, opts?)`, `extendSort(fn, opts?)` (integrated into the host session sidebar) |
| `sdk.theme` | `registerTheme(theme)`, `injectCssLayer(css, layerId?)` |
| `sdk.panes` | `registerTemplate(spec, opts?)` (registers multi-pane layout templates rendered by host pane bar & grid) |
| `sdk.disposeAll()` | Disposes every tracked registration in reverse order |

### Right-sidebar inspector panels

`sdk.ui.panel({ id, title, description, renderIcon, renderBody, sessionOnly?, wide?, order?, badgeCount? })` adds a tab to the host's right sidebar next to the built-in Files/Changes/Details/Tools/Logs panels. Registrations are reactive (`subscribeInspectorPanels`), sorted by `order` among plugin panels, merged into the host registry, and removed when the plugin is disabled. `renderBody` receives `{ session, workspace, messages, pending, waiting, open }`, so a panel can render session-scoped live state — typically fed by `sdk.api.openSseStream` for a plugin route and `sdk.events.subscribe` for host events, which avoids polling.

## Host routing

The host app addresses state by path, not by query string: `/session/<sessionId>` is one conversation, `/pane/<paneId>` is one saved pane (its members, template, slots, and split sizes all come from `GET /api/panes/:id`), and `/plugins` / `/gallery` are overlay pages. There is no ad-hoc split: a multi-pane layout only exists as a saved pane, so a URL is always reconstructable and a `pane.*` stream item keeps every open tab in step. The `nav.pages` slot context exposes `{ selectedId, route, pluginsOpen, galleryOpen, openPlugins, openGallery, onSelect }` for plugin navigation surfaces.

## UI Extensibility (`src/ui/runtime/`)

- **`<Slot id="..." context={...} fallback={...} alwaysRender? />`:** Renders registered plugin slot items sorted by `order` ascending (tie-broken by `id`), filtered by `when?.(context)`. Returns `null` when empty unless `alwaysRender` is set or `fallback` is supplied. Each plugin item renders inside `<PluginErrorBoundary>`.
- **`<Overridable id="..." props={...} fallback={(props) => <JSX />} />`:**
  - Composes overrides registered for `id` sorted by `priority` descending (tie-broken by `pluginId`):
  - `mode: 'disable'` suppresses rendering (returns `null`).
  - `mode: 'replace'` substitutes the highest-priority replacement component.
  - `mode: 'wrap'` nests wrappers outermost-first; each wrapper receives `{ Original, ...props }` where `<Original {...nextProps} />` delegates to the next override down the chain and ultimately to the host fallback.
  - Wraps host `fallback(props)` inside a stable `OverridableFallbackHost` so inline arrow closures do not remount child overlays/dialogs on re-renders.
  - Isolates overrides in `<PluginErrorBoundary>` with a recovery card and host `Disable plugin` button (`setPluginUiHandlers`).

## Interface-C Client Runtime (`@dirijen/web-sdk/client`)

`@dirijen/web-sdk/client` is deliberately React-component-free so headless scripts and Node tests can import the wire clients directly:

- **`api/` (`WireClient`):** Typed HTTP/SSE ports (`adapters`, `attachments`, `attention`, `auth`, `events`, `files`, `git`, `logs`, `panes`, `policy`, `sessions`, `system`, `workspaces`).
- **`runtime/`:** `createHttpTransport`, `WireError`, `describeError`, `createBrowserStorage`, `responsive` (`isCompactViewport`), `shell-layout` persistence.
- **`hooks/*` (`@dirijen/web-sdk/client/hooks` / `@dirijen/web-sdk/client/hooks/*`):** React hooks (`useCompactViewport`, `useTouchOrCompact`, `useContainerSplit`, `useKeyboardCollapseViewport`, `useShellLayout`, `useVisualViewportSync`).

## UI Kit (`@dirijen/web-sdk/ui`)

Exports the shared Dirijen design system:

- **22 shadcn primitives (`src/ui/components/ui/`):** `Alert`, `Badge`, `Button`, `Card`, `Checkbox`, `Collapsible`, `Dialog`, `DropdownMenu`, `Input`, `Label`, `Popover`, `RadioGroup`, `ScrollArea`, `Select`, `Separator`, `Sheet`, `Skeleton`, `Switch`, `Tabs`, `Textarea`, `Toast`, `Tooltip`.
- **13 shared composites (`src/ui/components/`):** `AttachmentStrip`, `ChoiceChips`, `CopyButton`, `EmptyState`, `FactList`, `Field`, `FolderBrowser`, `IconButton`, `OptionListItem`, `SearchInput`, `SegmentedControl`, `StatusBadge`, `ToastProvider` (`useToast`).
- **Utilities:** `@dirijen/web-sdk/ui/utils` (`cn`, `resolvePortalContainer`) and `@dirijen/web-sdk/ui/format` (`shortPath`, `folderName`, `formatRelativeTime`, `deriveTitleFromText`, `copyToClipboard`).
