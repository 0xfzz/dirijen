# 04 — UI & design system

## Tokens & CSS Cascade

- **Single token owner:** `src/client/styles/globals.css` defines light (`:root`) and dark (`.dark`) custom properties, typography sizes, shadows, and semantic status tokens, compiled via `@tailwindcss/cli` (`build.mjs`) to `public/globals.css`.
- **Pre-paint theme initialization:** `src/client/theme/prepaint.js` (copied to `public/theme-init.js`) applies the stored theme (`dirijen-web:theme`) before React mounts to prevent flicker. Custom plugin themes register into `@dirijen/web-sdk/client`'s `theme-registry.ts` and render in `src/client/theme/theme-control.tsx`.
- **CSS Layer Ordering & Standalone Plugin Styles:** `globals.css` declares `@layer dirijen-plugins;` **before** `@import "tailwindcss" source(none);`. `buildPlugin()` in `@dirijen/web-sdk/dev` compiles Tailwind v4 utility classes found in plugin `.ts`/`.tsx` files against `@dirijen/web-sdk/styles/plugin-tokens.css` and wraps plugin CSS in `@layer dirijen-plugins { ... }` inside `dist/styles.css`, so plugins can style freely using utility classes without rebuilding `@dirijen/web` and without overriding host `@layer utilities`.

## Primitives, Gallery & `lint-shadcn.ts`

`packages/web/components.json` keeps the shadcn metadata (`style: "new-york"`, `iconLibrary: "phosphor"`, `tailwind.cssVariables: true`, `baseColor: "neutral"`, `prefix: ""`).

Because shared UI primitives and composites live in `packages/web-sdk/src/ui/components/`, `scripts/lint-shadcn.ts` (`bun run lint:ui`) automatically resolves `../web-sdk` and enforces with a TypeScript AST walk:

1. **Primitives (`ui/*.tsx`, 22 files):** Must import `cn` from `@dirijen/web-sdk/ui` (or `lib/utils.ts`) and emit `data-slot="..."`.
2. **Consumers (`src/client/**/*.tsx` + 13 shared composites):** Cannot render raw `<button>`, `<input>`, `<select>`, `<option>`, `<textarea>`, `<label>`, `<dialog>`, `<details>`, `<summary>`, `<hr>`, raw UI `<svg>`, raw `<div role="alert">` (except `field.tsx`), forbidden icon packs (`lucide-react`, `@heroicons/react`, `react-icons`, `@radix-ui/react-icons`), or hardcoded hex/`rgb()` color literals.
3. **100% Gallery coverage:** Every exported primitive and shared component (except global root providers like `ToastProvider`) must be rendered in `/__ui-gallery` (`src/client/gallery/`).

## Extensibility Surfaces in the Shell

Host components expose declarative [`<Slot />`, `<Overridable />`, `<ActionBar />` / `<ActionMenuItems />`, and `<ScopeProvider />`](../../web-sdk/docs/03-client-sdk-and-ui.md) boundaries, wire built-in panels, pages, sidebar views, file previewers, and completion providers through the same `ExtensionPoints` as plugins, and route all `DisplayDomain` surfaces through `src/client/display/adapter.tsx` (`DisplayTarget` + `DisplaySessionProvider`, which propagates `input.context.session` cleanly inside `SessionPane`) and `src/client/display/renderer.tsx` (`setDisplayRenderEnhancers` for Markdown, `@speed-highlight/core`, and `diff`):

- **`ExtensionPoints` & Scopes:** `ExtensionPoints.overlayPage`, `ExtensionPoints.inspectorPanel`, `ExtensionPoints.sidebarView`, `ExtensionPoints.filePreviewer`, `ExtensionPoints.completionProvider`, and `ExtensionPoints.paneTemplate`, paired with hierarchical `<ScopeProvider>` (`app -> workspace -> pane -> session -> textBuffer`).
- **`<ActionBar />` / `<ActionMenuItems />` locations:** `composer.addMenu`, `composer.toolbar.left`, `composer.toolbar.right`, `sidebar.actions.menu`, `sidebar.footer.menu`, `session.item.menu`, `thread.header.menu`.
- **`<Overridable />` IDs:** `app.login`, `app.root`, `app.onboarding`, `shell.sidebar`, `shell.layout`, `shell.inspector`, `sidebar.panes`, `pane.dialog`, `pane.bar`, `pane.emptySlot`, `thread.pane`, `thread.header`, `composer.root`, `inspector.panel`, `file.preview.header`.
- **`<Slot />` IDs:** `nav.pages`, `shell.banner`, `sidebar.header`, `sidebar.footer`, `pane.card.actions`, `pane.bar.left`, `pane.bar.actions`, `pane.emptySlot.options`, `thread.empty`, `thread.header.right`, `transcript.above`, `transcript.below`, `composer.backdrop`, `composer.above`, `composer.below`, `composer.actions.left`, `composer.actions.right`, `inspector.header`, `file.preview.actions`.
- **`DisplayDomain`s:** `transcript.block`, `transcript.message`, `attention.request`, `file.preview`, `git.change`, `tool.change`, `sidebar.session`, `sidebar.workspace`, `inspector.section`, `log.entry`, plus `plugin.*`.

## Plugin Manager UI (`/plugins`)

`src/client/plugins/manager-page.tsx` (registered via `ExtensionPoints.overlayPage`) provides live management over `/api/plugins/*`:

- Lists discovered/installed plugins with status badges (`active`, `disabled`, `error`, etc.), layer, priority, granted capabilities, and error alerts (`lastError` + restart banner when server changes require a restart).
- Supports safe-mode reload (`?safeMode=1`), local plugin installation with dry-run capability preview (`preview: true`), enable/disable/reload/reorder (hot-applied in open browser sessions over SSE `plugin.lifecycle` with `?rev=` cache-busting), schema-driven settings editing (`settingsSchema`), and uninstall.
- Runtime plugin errors inside any `<Slot />`, `<Overridable />`, or `DisplayRenderer` are contained by `PluginErrorBoundary` with a `Disable plugin` recovery action.
