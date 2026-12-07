# 03 — Client SDK & UI kit

Browser plugins run as bundled ESM modules loaded by `@dirijen/web` against the shared host module shim (`globalThis.__DIRIJEN_HOST__`), so React hooks, context providers, theme tokens, and registries are never duplicated.

## `ClientPluginSdk` (`src/client/plugins/context.ts`)

Each client plugin entrypoint (`export function setup(sdk: ClientPluginSdk)` or default export returning an optional cleanup callback) receives a scoped SDK that tracks every registration for automatic cleanup via `sdk.disposeAll()` on disable/unload:

| Namespace | Methods |
|---|---|
| `sdk.display` | `adapter` (`DisplayAdapter`), `registerTranslator(translator)` (automatically passes `sdk` as the 3rd translator argument) |
| `sdk.ui` | `slot(slotId, item)` (or `registerSlotItem`), `wrap(targetId, wrapper, opts?)`, `replace(targetId, component, opts?)`, `disable(targetId, opts?)`, `registerComponentOverride` |
| `sdk.composer` | `interceptSubmit(handler, opts?)` (modify text/attachments/references or `{ cancel: true, reason? }` before submit) |
| `sdk.thread` | `addEventFolder({ id?, initial?, reduce })` (folds incoming SSE `StreamItem`s) |
| `sdk.sessions` | `extendFilter(fn, opts?)`, `extendSort(fn, opts?)` (integrated into the host session sidebar) |
| `sdk.theme` | `registerTheme(theme)`, `injectCssLayer(css, layerId?)` |
| `sdk.panes` | `registerTemplate(spec, opts?)` (registers multi-pane layout templates rendered by host pane bar & grid) |
| `sdk.disposeAll()` | Disposes every tracked registration in reverse order |

## UI Extensibility (`src/ui/runtime/`)

- **`<Slot id="..." context={...} fallback={...} alwaysRender? />`:** Renders registered plugin slot items sorted by `order` descending, filtered by `when?.(context)`. Returns `null` when empty unless `alwaysRender` is set or `fallback` is supplied. Each plugin item renders inside `<PluginErrorBoundary>`.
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
