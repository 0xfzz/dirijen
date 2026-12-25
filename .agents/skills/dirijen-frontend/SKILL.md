---
name: dirijen-frontend
description: Enforce Dirijen UI design system, @dirijen/web-sdk/ui primitives, semantic tokens, 100% gallery coverage, motion/theme parity, plugin-first extensibility, and client boundaries on every frontend change.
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
- **Atoms** (`packages/web-sdk/src/ui/components/ui/`): `Button`, `Input`, `Textarea`, `Select`, `Card`, `Badge`, `Alert`, `Dialog`, `Sheet`, `Popover`, `Tabs`, `Tooltip`, `Kbd`, `Skeleton`, etc.
- **Molecules** (`packages/web-sdk/src/ui/components/`): `Field`, `SearchInput`, `IconButton`, `CopyButton`, `StatusBadge`/`StatusDot`, `SegmentedControl`, `ChoiceChipGroup`, `OptionListItem`, `EmptyState`, `FactList`, `ListFrame`, `PaneHeading`.
- **Organisms** (`packages/web-sdk/src/ui/components/composed/`): `AgentAvatar`, `AttachmentStrip`, `FolderBrowser`, `SchemaSettingsForm`, `ToastProvider`/`useToast`.
- **Templates** (`packages/web/src/client/templates/`): `StandalonePageTemplate`, `ManagerPageTemplate`, `SettingsPaneTemplate`, `InspectorPanelTemplate`.

**Disallowed outside `ui/` primitives:** raw `<button>`, `<input>`, `<select>`, `<option>`, `<textarea>`, `<label>`, `<dialog>`, `<details>`, `<summary>`, `<hr>`, raw `<div role="alert">`, raw UI `<svg>`, and non-Phosphor icon packs. Use **`@phosphor-icons/react`** exclusively.

New primitives in `packages/web-sdk/src/ui/components/ui/*.tsx` must import `cn` from `@dirijen/web-sdk/ui` and expose `data-slot="..."`. Do not add `.oxlintrc.json` restyle/inline-style/arbitrary-value exceptions unless strictly required (canvas, virtualizer, dynamic geometry).

## 2. Semantic design-token discipline

- **Colors & surfaces:** Use semantic `@theme` tokens (`bg-card`, `bg-surface-subtle`, `bg-surface-panel`, `border-border`, `border-border-subtle`, `text-foreground`, `text-muted-foreground`, `text-destructive`). Never hardcode hex/`rgb()`/`hsl()`, `bg-white`/`bg-black` outside primitives, or retired border-opacity ladders.
- **Typography:** Use semantic `type-*` roles (`type-hero`, `type-page-title`, `type-body`, `type-caption`, `type-label`, `type-control*`, `type-code*`, `type-identifier`, `type-kbd`, `type-dense-table`). Never use raw `text-xs/sm/base/lg/...`, `font-sans`/`font-mono`, `leading-*`, `tracking-*`, `uppercase`, `font-bold`, or sub-11px sizes.
- **Elevation & chrome:** Use `shadow-elev-1/2/3` only. Avoid retired `shadow-*` utilities, inset white highlights, `backdrop-blur` in shared chrome, left-accent borders on cards/callouts, and hand-rolled count pills.
- **Plugin CSS isolation:** Build plugin styles via `buildPlugin()` against `@dirijen/web-sdk/styles/plugin-tokens.css` inside `@layer dirijen-plugins`, using plugin-prefixed classes allowed in that plugin's `.oxlintrc.json`.

## 3. 100% UI gallery coverage (`/__ui-gallery`)

Every new or changed primitive, shared composite, template, or workspace surface must be represented in `packages/web/src/client/gallery/` covering realistic states (default, loading, empty, error/warning, disabled) in light and dark modes so `bun run lint:ui` stays at 100% gallery coverage.

## 4. Theme, motion, responsive & accessibility parity

- **Themes:** Rely strictly on semantic CSS custom properties so `:root`, `.dark`, and plugin-registered themes stay legible.
- **Motion:** Honor both `html[data-animations="off"]` and OS `prefers-reduced-motion`. Use `LiveAppear` (with stable `appearKey`), `AnimatedCollapsibleContent`, or `useMotionEnabled()` from `@dirijen/web-sdk/ui`. Reserve `animate-pulse` for `<Skeleton>`; avoid `active:translate-y`; gate press scale behind `coarse:active:scale-*`.
- **Responsive & PWA:** Use `@dirijen/web-sdk/client/runtime/responsive` and `@dirijen/web-sdk/client/hooks`; preserve safe-area insets and `no-drag` on interactive controls inside titlebar drag strips.

## 5. Plugin-first extensibility & client boundaries

- **Open/closed surfaces:** Wrap major screens, headers, toolbars, sidebar sections, empty states, and dialogs with `<Overridable id="...">`; expose `<Slot id="..." />` and `<ActionBar />` / `<ActionMenuItems />`; route domain cards/previews through `<DisplayTarget>` / `DisplayRenderer`.
- **Strict client boundary:** `packages/web/src/client/**` may only import from `@dirijen/web-sdk/*` — never `@dirijen/protocol`, `@dirijen/platform`, `@dirijen/runtime`, or concrete adapter/plugin packages (`check-client-boundary.ts`).
- **Shared hooks/stores:** Reuse `useAsyncResource`, `useStreamLoader`, `useNow`, `createObservableStore`, `lib/storage-keys.ts`, and `describeError` instead of duplicating retry effects, timers, or raw `window.localStorage` calls.

## 6. Mandatory frontend verification checklist

1. `bun run lint:shadcn`
2. `bun run lint:ui`
3. `bun run --cwd packages/web build` (plus `bun run --cwd plugins/<name> build` for touched plugins)
4. `bun test packages/web/test/shadcn-lint.test.ts packages/web-sdk/test/ui-token-parity.test.ts` + targeted unit/`fast-check` tests (and `tla-ts` model updates if client stores/FSMs changed)
5. `bun run verify` before completing the task.
