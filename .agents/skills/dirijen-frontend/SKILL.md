---
name: dirijen-frontend
description: Use when creating, editing, or reviewing any .tsx or .css file, UI text, layout, theme, motion, or plugin panel in Dirijen. Covers shared UI primitives, design tokens, gallery coverage, plugin surfaces, and browser checks.
---

# Dirijen Frontend & UI Consistency

Load this skill whenever creating or modifying any frontend or UI code in:
- `packages/web/src/client/**`
- `packages/web-sdk/src/ui/**`
- `packages/web-sdk/src/client/**`
- `packages/plugin-annotation/**`
- `plugins/*/src/**` (`*.tsx`, `*.css`)

Reference: [`packages/web/docs/04-ui-and-design-system.md`](../../../packages/web/docs/04-ui-and-design-system.md).

## 1. Reuse `@dirijen/web-sdk/ui` atomic primitives

Compose from existing layers — never hand-roll controls:
- **Atoms** (`packages/web-sdk/src/ui/components/ui/`): `Button`, `Input`, `Textarea`, `Select`, `Card`, `Badge`, `Alert`, `Dialog`, `Sheet`, `Popover`, `Tabs`, `Tooltip`, `Kbd`, `Skeleton`, `Spinner`, etc.
- **Molecules** (`packages/web-sdk/src/ui/components/`): `Field`, `SearchInput`, `IconButton`, `CopyButton`, `StatusBadge`/`StatusDot`, `SegmentedControl`, `ChoiceChipGroup`, `OptionListItem`, `EmptyState`, `FactList`, `ListFrame`, `PaneHeading`, `LoadingState`, `PanelHeaderBar`, `WorkbenchToolbar`, `WorkbenchMetaBar`, `WorkbenchAlert`.
- **Organisms** (`packages/web-sdk/src/ui/components/composed/`): `AttachmentStrip`, `FolderBrowser`, `SchemaSettingsForm`, `ToastProvider`/`useToast`.
- **Templates** (`packages/web/src/client/templates/`): `StandalonePageTemplate`, `ManagerPageTemplate`, `SettingsPaneTemplate`, `InspectorPanelTemplate`.

**Disallowed outside `ui/` primitives:** raw `<button>`, `<input>`, `<select>`, `<option>`, `<textarea>`, `<label>`, `<dialog>`, `<details>`, `<summary>`, `<hr>`, raw `<div role="alert">`, raw UI `<svg>`, and non-Phosphor icon packs. Use **`@phosphor-icons/react`** exclusively.

**Panel states:** use `Spinner` for busy indicators (never `SpinnerGap` + `animate-spin`), `LoadingState` for a captioned loading block, and `PanelHeaderBar` for a panel or previewer action strip. These own their spacing: pick a `size`/`justify`/`gap` variant rather than passing padding classes.

**React 19:** take `ref` as a prop; no `forwardRef`. Join conditional classes with `cn`, not template strings.

New primitives in `packages/web-sdk/src/ui/components/ui/*.tsx` must import `cn` from `@dirijen/web-sdk/ui` and expose `data-slot="..."`. Do not add `.oxlintrc.json` restyle/inline-style/arbitrary-value exceptions unless strictly required (canvas, virtualizer, dynamic geometry).

## Parsers and data boundaries

- Never call `marked`, `@speed-highlight/core`, `diff`, `papaparse`, or `pdfjs-dist` from a component: go through `packages/web/src/client/lib/engines/`. Import the PDF adapter only from the lazy previewer.
- Never cast `JSON.parse` output. Use `parseJsonWith` with a `valibot` schema from `packages/web/src/client/lib/boundary-schemas.ts`.

## 2. Semantic design-token discipline

- **Colors & surfaces:** Use semantic `@theme` tokens (`bg-card`, `bg-surface-subtle`, `bg-surface-panel`, `border-border`, `border-border-subtle`, `text-foreground`, `text-muted-foreground`, `text-destructive`). Never hardcode hex/`rgb()`/`hsl()`, `bg-white`/`bg-black` outside primitives, or retired border-opacity ladders.
- **Typography:** Use semantic `type-*` roles (`type-hero`, `type-page-title`, `type-body`, `type-caption`, `type-label`, `type-control*`, `type-code*`, `type-identifier`, `type-kbd`, `type-dense-table`). Only `type-code*` is monospace, for code and shell text; paths, ids, names and shortcuts use sans roles. Never use raw `text-xs/sm/base/lg/...`, `font-sans`/`font-mono`, `leading-*`, `tracking-*`, `uppercase`, `font-bold`, or sub-11px sizes.
- **Elevation & chrome:** Use `shadow-elev-1/2/3` only. Avoid retired `shadow-*` utilities, inset white highlights, `backdrop-blur` in shared chrome, left-accent borders on cards/callouts, and hand-rolled count pills.
- **Plugin CSS isolation:** Build plugin styles via `buildPlugin()` against `@dirijen/web-sdk/styles/plugin-tokens.css` (source: `packages/web-sdk/src/ui/styles/plugin-tokens.css`) inside `@layer dirijen-plugins`, using plugin-prefixed classes allowed in that plugin's `.oxlintrc.json`.

## 3. 100% UI gallery coverage (`/__ui-gallery`)

Every new or changed primitive, shared composite, template, or workspace surface must be represented in `packages/web/src/client/gallery/` covering realistic states (default, loading, empty, error/warning, disabled) in light and dark modes so `bun run lint:ui` stays at 100% gallery coverage.

## 4. Theme, motion, responsive & accessibility parity

- **Themes:** Rely strictly on semantic CSS custom properties so `:root`, `.dark`, and plugin-registered themes stay legible.
- **Motion:** Honor both `html[data-animations="off"]` and OS `prefers-reduced-motion`. Use `LiveAppear` (with stable `appearKey`), `AnimatedCollapsibleContent`, or `useMotionEnabled()` from `@dirijen/web-sdk/ui`. Reserve `animate-pulse` for `<Skeleton>`; avoid `active:translate-y`; gate press scale behind `coarse:active:scale-*`.
- **Responsive & PWA:** Use `@dirijen/web-sdk/client/runtime/responsive` and `@dirijen/web-sdk/client/hooks`; preserve safe-area insets and `no-drag` on interactive controls inside titlebar drag strips.

## 5. Plugin-first extensibility & client boundaries

- **Open/closed surfaces:** Declare every screen region (panel, dialog, card, row, toolbar) with `defineSurface('area.name', Component)` and add the id to the catalog in `packages/web-sdk/src/contracts/surfaces.ts`. `bun run check:surfaces` fails on an exported component that is neither a surface nor listed with a reason in `scripts/surface-exemptions.json`. Approval prompts, the login screen and the plugin manager stay protected: no surface inside them. Also expose `<Slot id="..." />` and `<ActionBar />` / `<ActionMenuItems />`; route domain cards/previews through `<DisplayTarget>` / `DisplayRenderer`.
- **Strict client boundary:** `packages/web/src/client/**` may only import from `@dirijen/web-sdk/*` — never `@dirijen/protocol`, `@dirijen/platform`, `@dirijen/runtime`, or concrete adapter/plugin packages (`check-client-boundary.ts`).
- **Shared hooks/stores:** Reuse `useAsyncResource`, `useStreamLoader`, `useNow`, `createObservableStore`, `lib/storage-keys.ts`, and `describeError` instead of duplicating retry effects, timers, or raw `window.localStorage` calls.

## 6. Mandatory frontend verification checklist

1. While working: `bun run lint:shadcn && bun run lint:ui`, plus targeted unit and `fast-check` tests (and the `tla-ts` model if a client store or FSM changed).
2. Build the web package (`bun run --cwd packages/web build`) and each plugin you touched (`bun run --cwd plugins/<name> build`).
3. `bun packages/web/scripts/ux-shots.ts --only=<scene>`, then **open the images** in `.dirijen/ux-shots/`: desktop and phone, light and dark. If your screen has no scene, add one.
4. Lines that carry meaning (tree lines, connectors) must be clearly visible in both themes. Border tokens are too faint for them, and no lint or markup test notices.
5. `bun run verify` before completing the task.
