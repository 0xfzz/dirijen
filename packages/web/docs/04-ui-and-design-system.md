# 04 — UI & design system

## Tokens & CSS Cascade

- **Single token owner:** `src/client/styles/globals.css` defines light (`:root`) and dark (`.dark`) custom properties, typography sizes, shadows, and semantic status tokens, compiled via `@tailwindcss/cli` (`build.mjs`) to `public/globals.css`.
- **Pre-paint theme initialization:** `src/client/theme/prepaint.js` (copied to `public/theme-init.js`) applies the stored theme (`dirijen-web:theme`) before React mounts to prevent flicker. Custom plugin themes register into `@dirijen/web-sdk/client`'s `theme-registry.ts` and render in `src/client/theme/theme-control.tsx`.
- **CSS Layer Ordering:** `globals.css` declares `@layer dirijen-plugins;` **before** `@import "tailwindcss" source(none);`. `buildPlugin()` in `@dirijen/web-sdk/dev` automatically wraps external plugin stylesheets in `@layer dirijen-plugins { ... }` so plugin styles inherit tokens cleanly and never override host `@layer utilities`.

## Primitives, Gallery & `lint-shadcn.ts`

`packages/web/components.json` keeps the shadcn metadata (`style: "new-york"`, `iconLibrary: "phosphor"`, `tailwind.cssVariables: true`, `baseColor: "neutral"`, `prefix: ""`).

Because shared UI primitives and composites live in `packages/web-sdk/src/ui/components/`, `scripts/lint-shadcn.ts` (`bun run lint:ui`) automatically resolves `../web-sdk` and enforces with a TypeScript AST walk:

1. **Primitives (`ui/*.tsx`, 22 files):** Must import `cn` from `@dirijen/web-sdk/ui` (or `lib/utils.ts`) and emit `data-slot="..."`.
2. **Consumers (`src/client/**/*.tsx` + 13 shared composites):** Cannot render raw `<button>`, `<input>`, `<select>`, `<option>`, `<textarea>`, `<label>`, `<dialog>`, `<details>`, `<summary>`, `<hr>`, raw UI `<svg>`, raw `<div role="alert">` (except `field.tsx`), forbidden icon packs (`lucide-react`, `@heroicons/react`, `react-icons`, `@radix-ui/react-icons`), or hardcoded hex/`rgb()` color literals.
3. **100% Gallery coverage:** Every exported primitive and shared component (except global root providers like `ToastProvider`) must be rendered in `/__ui-gallery` (`src/client/gallery/`).

## Extensibility Surfaces in the Shell

Host components expose named [`<Slot />` and `<Overridable />`](../../web-sdk/docs/03-client-sdk-and-ui.md) mount points and wire all `DisplayDomain` surfaces through `src/client/display/adapter.tsx` (`DisplayTarget` + `DisplaySessionProvider`, which propagates `input.context.session` cleanly inside `SessionPane`) and `src/client/display/renderer.tsx` (`setDisplayRenderEnhancers` for Markdown, `@speed-highlight/core`, and `diff`):

- **`<Overridable />` IDs:** `app.login`, `app.root`, `app.onboarding`, `shell.sidebar`, `shell.layout`, `shell.inspector`, `sidebar.panes`, `pane.dialog`, `pane.bar`, `pane.emptySlot`, `thread.pane`, `thread.header`, `composer.root`, `inspector.panel`, `file.preview.header`.
- **`<Slot />` IDs:** `nav.pages`, `shell.banner`, `sidebar.header`, `sidebar.footer`, `pane.card.actions`, `pane.bar.left`, `pane.bar.actions`, `pane.emptySlot.options`, `thread.empty`, `thread.header.right`, `transcript.above`, `transcript.below`, `composer.above`, `composer.below`, `composer.actions.left`, `composer.actions.right`, `inspector.header`, `file.preview.actions`.
- **`DisplayDomain`s:** `transcript.block`, `transcript.message`, `attention.request`, `file.preview`, `git.change`, `tool.change`, `sidebar.session`, `sidebar.workspace`, `inspector.section`, `log.entry`, plus `plugin.*`.

## Plugin Manager UI (`/plugins`)

`src/client/plugins/manager-page.tsx` provides live management over `/api/plugins/*`:

- Lists discovered/installed plugins with status badges (`active`, `disabled`, `error`, etc.), layer, priority, granted capabilities, and error alerts (`lastError` + restart banner when changes require a server restart).
- Supports safe-mode reload (`?safeMode=1`), local plugin installation with dry-run capability preview (`preview: true`), enable/disable, priority reordering, schema-driven settings editing (`settingsSchema`), and uninstall.
- Runtime plugin errors inside any `<Slot />`, `<Overridable />`, or `DisplayRenderer` are contained by `PluginErrorBoundary` with a `Disable plugin` recovery action.
