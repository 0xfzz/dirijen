# Reference UI Design System

> **Historical research inventory (pre-implementation):** This document recorded the
> external `pi-workflow-extensions/web` reference app prior to
> building `@dirijen/web`. In the shipped package (`packages/web/`), 21 UI primitives
> were vendored (without `Skeleton`), `build.mjs` sets `splitting: false`, theme storage
> uses `"dirijen-web:theme"`, and plugin/lightbox layers were dropped. See
> [`../PLAN.md`](../PLAN.md) and [`../../README.md`](../../README.md) for shipped state.

Source analysed: `pi-workflow-extensions/web` (npm name `pi-web-minimal`, `web/package.json:2`).
Target: a fresh, standalone `@dirijen/web` chat UI for coding-agent harnesses that is visually + structurally
consistent with this reference but does **not** depend on `pi-workflow-extensions`.

Paths below are relative to the `pi-workflow-extensions/` repository. Every factual claim was re-opened in the
source for this revision; line numbers are given where they were read or grepped. A claim sourced only from prose
docs (not code) is marked **[doc-sourced]**.

---

## 1. TOKENS

**Owner file: `web/core/client/globals.css`** — the *only* source of palette tokens
(`web/docs/design-system.md:9` "Owner CSS"; `web/README.md:45–47` "does not redefine the palette").
`:root` starts at `globals.css:22`, `.dark` (applied to `<html>`) at `globals.css:176`.

Format: **plain hex / `rgba()` values exposed as shadcn-style CSS custom properties.** This is *not* HSL-triplet
shadcn (`--primary: 240 5.9% 10%`) and *not* OKLCH. Values are lifted into Tailwind v4 utilities by a
`@theme inline { --color-*: var(--*) ... }` bridge at `globals.css:326`, so `bg-primary`, `text-muted-foreground`,
`text-ui-md`, `shadow-panel` resolve, and z-index tokens are consumed as arbitrary values `z-(--z-popover)`.

`web/core/client/base.css` holds **only legacy shell aliases** (`--bg`, `--fg`, `--ok`, `--error`, `--text`,
`--hover`, ...) that map back to globals.css tokens — the `:root` block spans `base.css:3–29`. It sets
`color-scheme: light` (`base.css:6`) and repeats `color-scheme: dark` in `.dark` (`base.css:33–35`), but redefines no
palette value.

### 1a. shadcn palette tokens (owner `web/core/client/globals.css`)

| Token | Light `:root` | Dark `.dark` | Line (light / dark) |
| --- | --- | --- | --- |
| `--radius` | `0.5rem` | (not redefined) | 70 / — |
| `--background` | `#ffffff` | `#191919` | 71 / 177 |
| `--foreground` | `#292927` | `#e7e7e5` | 72 / 178 |
| `--card` | `#ffffff` | `#202020` | 73 / 179 |
| `--card-foreground` | `#292927` | `#e7e7e5` | 74 / 180 |
| `--popover` | `#ffffff` | `#202020` | 75 / 181 |
| `--popover-foreground` | `#292927` | `#e7e7e5` | 76 / 182 |
| `--primary` | `#41413c` | `#d4d4cf` | 77 / 183 |
| `--primary-foreground` | `#ffffff` | `#191919` | 78 / 184 |
| `--secondary` | `#f4f4f2` | `#292929` | 79 / 185 |
| `--secondary-foreground` | `#292927` | `#e7e7e5` | 80 / 186 |
| `--muted` | `#f4f4f2` | `#292929` | 81 / 187 |
| `--muted-foreground` | `#65655f` | `#adadaa` | 82 / 188 |
| `--ui-accent` | `#f4f4f2` | `#292929` | 83 / 189 |
| `--ui-accent-foreground` | `#292927` | `#e7e7e5` | 84 / 190 |
| `--destructive` | `#c94f38` | `#f0705a` | 85 / 191 |
| `--destructive-foreground` | `#ffffff` | `#191919` | 86 / 192 |
| `--border` | `#e9e9e5` | `#303030` | 87 / 193 |
| `--input` | `#e9e9e5` | `#303030` | 88 / 194 |
| `--ring` | `#767670` | `#8e8e89` | 89 / 195 |
| `--chart-1` | `#767670` | `#8e8e89` | 90 / 196 |
| `--chart-2` | `#65655f` | `#adadaa` | 91 / 197 |
| `--chart-3` | `#41413c` | `#d4d4cf` | 92 / 198 |
| `--chart-4` | `#e9e9e5` | `#303030` | 93 / 199 |
| `--chart-5` | `#292927` | `#e7e7e5` | 94 / 200 |
| `--sidebar` | `#f8f8f6` | `#1e1e1e` | 95 / 201 |
| `--sidebar-foreground` | `#292927` | `#e7e7e5` | 96 / 202 |
| `--sidebar-primary` | `#41413c` | `#d4d4cf` | 97 / 203 |
| `--sidebar-primary-foreground` | `#ffffff` | `#191919` | 98 / 204 |
| `--sidebar-accent` | `#eaeae6` | `#333333` | 99 / 205 |
| `--sidebar-accent-foreground` | `#292927` | `#e7e7e5` | 100 / 206 |
| `--sidebar-border` | `#e9e9e5` | `#303030` | 101 / 207 |
| `--sidebar-ring` | `#767670` | `#8e8e89` | 102 / 208 |

The accent token is named **`--ui-accent`** (not `--accent`) and is bridged to the `accent` utility —
`--color-accent: var(--ui-accent)` (`globals.css:343`) — to avoid clashing with Tailwind's own `accent-*` scale.
`.dark` also sets `color-scheme: dark` (`globals.css:209`).

### 1b. Semantic status tokens (owner `web/core/client/globals.css`)

| Token | Light | Dark | Line (light / dark) |
| --- | --- | --- | --- |
| `--success` | `#2f9e44` | `#5ec269` | 103 / 210 |
| `--success-foreground` | `#191919` | `#191919` | 104 / 211 |
| `--warning` | `#a06a18` | `#d9a03d` | 105 / 212 |
| `--warning-foreground` | `#ffffff` | `#191919` | 106 / 213 |
| `--info` | `#1d4ed8` | `#60a5fa` | 107 / 214 |
| `--info-foreground` | `#ffffff` | `#191919` | 108 / 215 |
| `--info-soft` | `rgba(59,130,246,0.15)` | `rgba(96,165,250,0.15)` | 151 / 216 |
| `--info-border` | `rgba(59,130,246,0.35)` | `rgba(96,165,250,0.35)` | 152 / 217 |
| `--subtle-foreground` | `#767670` | `#8e8e89` | 109 / 218 |
| `--scrim` | `rgba(24,28,33,0.35)` | `rgba(0,0,0,0.55)` | 110 / 219 |
| `--positive` | `#10b981` | `#34d399` | 153 / 249 |
| `--positive-soft` | `rgba(16,185,129,0.15)` | `rgba(52,211,153,0.16)` | 154 / 250 |
| `--positive-subtle` | `rgba(16,185,129,0.1)` | `rgba(52,211,153,0.1)` | 155 / 251 |
| `--positive-border` | `rgba(16,185,129,0.2)` | `rgba(52,211,153,0.25)` | 156 / 252 |
| `--positive-ring` | `rgba(16,185,129,0.25)` | `rgba(52,211,153,0.3)` | 157 / 253 |
| `--positive-edge` | `rgba(16,185,129,0.35)` | `rgba(52,211,153,0.4)` | 158 / 254 |
| `--status-warning` | `#f59e0b` | `#fbbf24` | 159 / 255 |
| `--status-warning-soft` | `rgba(245,158,11,0.15)` | `rgba(251,191,36,0.16)` | 160 / 256 |
| `--danger-bright` | `#ef4444` | `#f87171` | 161 / 257 |
| `--danger-soft` | `rgba(239,68,68,0.15)` | `rgba(248,113,113,0.16)` | 162 / 258 |
| `--danger-subtle` | `rgba(239,68,68,0.1)` | `rgba(248,113,113,0.1)` | 163 / 259 |
| `--danger-border` | `rgba(239,68,68,0.2)` | `rgba(248,113,113,0.25)` | 164 / 260 |
| `--danger-edge` | `rgba(239,68,68,0.35)` | `rgba(248,113,113,0.35)` | 165 / 261 |
| `--danger-alert` | `rgba(239,68,68,0.4)` | `rgba(248,113,113,0.45)` | 166 / 262 |
| `--brand` | `#2563eb` | `#60a5fa` | 173 / 269 |

Bridged to utilities in `globals.css:363–376`: `--color-success`, `-success-foreground`, `-warning`,
`-warning-foreground`, `-info`, `-info-foreground`, `-info-soft`, `-status-warning`, `-status-warning-soft`,
`-positive`, `-positive-soft`, `-danger-bright`, `-danger-soft`, `-brand`. The remaining tints
(`--positive-subtle/border/ring/edge`, `--danger-subtle/border/edge/alert`, `--info-border`) are consumed as raw
`var(--...)` in `base.css` / plugin CSS.

### 1c. Syntax / code / diff tokens (owner `web/core/client/globals.css`)

| Token | Light | Dark | Line (light / dark) |
| --- | --- | --- | --- |
| `--code` | `#f7f7f5` | `#151515` | 111 / 220 |
| `--code-comment` | `#6a737d` | `#6b7a8f` | 112 / 221 |
| `--code-keyword` | `#8250df` | `#c792ea` | 113 / 222 |
| `--code-string` | `#0a7a3d` | `#a6e3a1` | 114 / 223 |
| `--code-number` | `#a15c00` | `#f6c177` | 115 / 224 |
| `--code-type` | `#0b6e6e` | `#7fd1c0` | 116 / 225 |
| `--code-function` | `#0550ae` | `#8ab4ff` | 117 / 226 |
| `--code-variable` | `#24292f` | `#9ecbff` | 118 / 227 |
| `--code-tag` | `#cf222e` | `#f38ba8` | 119 / 228 |
| `--code-attribute` | `#953800` | `#e0af68` | 120 / 229 |
| `--code-punctuation` | `#57606a` | `#adadaa` | 121 / 230 |
| `--diff-add-bg` | `rgba(94,194,105,0.08)` | `rgba(94,194,105,0.12)` | 136 / 237 |
| `--diff-remove-bg` | `rgba(240,112,90,0.08)` | `rgba(240,112,90,0.12)` | 137 / 238 |
| `--git-panel-ins-fg` | `#2f9e44` | `#69db7c` | 138 / 239 |
| `--git-panel-del-fg` | `#c94f38` | `#ff6b6b` | 139 / 240 |
| `--inline-code-bg` | `rgba(127,127,127,0.15)` | `rgba(255,255,255,0.08)` | 140 / 241 |
| `--diagram-bg` | `#ffffff` | `#202020` | 141 / 242 |
| `--diagram-fg` | `#292927` | `#e7e7e5` | 142 / 243 |

Derived, in `:root` only (no `.dark` restatement):

- `--thinking-rainbow-1..6` → aliases of `--code-tag`, `--code-number`, `--code-string`, `--code-type`,
  `--code-function`, `--code-keyword` (`globals.css:124–129`).
- `--mask-solid: #ffffff` (`globals.css:130`, restated `.dark` at 231) — the mask stop for the running-row ring in
  `base.css`.
- `--image-overlay-bg` (`rgba(0,0,0,0.65)` / `rgba(0,0,0,0.8)`), `--on-overlay: #ffffff`, and the three lightbox
  hooks `--yarl__color_backdrop` / `--yarl__color_button` / `--yarl__color_button_active`
  (`globals.css:146–150`, `.dark` 247–248).

Note: `base.css:28` sets `--code-punctuation: var(--subtle-foreground)` inside its own `:root`, which shadows the
globals.css hex when both sheets load. That is deliberate — punctuation reads as faint text, not as the ANSI grey.

### 1d. Host type / space / radius / elevation / z / motion tokens (owner `globals.css` `:root`)

`globals.css:23` declares itself "Single owner of host typography, spacing, radius, elevation, z-index, and motion
tokens."

| Token | Value | Line |
| --- | --- | --- |
| `--ui-font-sans` | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif` | 24 |
| `--ui-font-mono` | `ui-monospace, "SF Mono", Menlo, Consolas, monospace` | 25 |
| `--font-mono` | `var(--ui-font-mono)` (alias) | 26 |
| `--ui-text-2xs` | `10px` → `text-ui-2xs` | 27 |
| `--ui-text-xs` | `11px` | 28 |
| `--ui-text-sm` | `12px` | 29 |
| `--ui-text-md` | `13px` | 30 |
| `--ui-text-lg` | `14px` (body default, `base.css:49`) | 31 |
| `--ui-text-xl` | `16px` | 32 |
| `--ui-text-2xl` | `20px` | 33 |
| `--ui-text-display` | `24px` | 34 |
| `--ui-text-hero` | `32px` | 35 |
| `--ui-space-1..6,8` | `4, 8, 12, 16, 20, 24, 32px` (there is no `--ui-space-7`) | 36–42 |
| `--ui-radius-sm/md/lg/xl/pill` | `4px / 8px / 12px / 16px / 999px` | 43–47 |
| `--chat-content-max-width` | `800px` | 48 |
| `--z-base … --z-lightbox` | `0, 10, 20, 30, 40, 50, 60, 70, 80` | 50–58 |
| `--duration-instant` | `0ms` | 60 |
| `--duration-fast` | `120ms` | 61 |
| `--duration-normal` | `180ms` | 62 |
| `--duration-slow` | `260ms` | 63 |
| `--duration-spinner` | `750ms` | 64 |
| `--duration-ambient` | `1800ms` | 65 |
| `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | 66 |
| `--ease-enter` | `cubic-bezier(0, 0, 0.2, 1)` | 67 |
| `--ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` | 68 |

z-index and duration tokens are consumed through Tailwind arbitrary values — `z-(--z-popover)`, `z-(--z-toast)`,
`duration-(--duration-fast)`, `ease-(--ease-standard)` — in `components/ui/tooltip.tsx`, `dropdown-menu.tsx`,
`toast.tsx`, `button.tsx`, not as `z-popover` / `duration-fast` class names. All of them are re-exported as Tailwind
theme keys in the `@theme inline` bridge (`globals.css:407–438`).

Reduced motion (`globals.css:272–281`): inside `@media (prefers-reduced-motion: reduce)` the block zeroes
`--duration-fast`, `-normal`, `-slow`, `-spinner`, `-ambient` and disables the spinner/skeleton animation.
`--duration-instant` is untouched (already `0ms`). `base.css` adds its own guards at `base.css:481, 525, 925, 1567,
2099`.

Elevation shadows — 14 tokens, all in `:root` with deeper `.dark` values (`globals.css:131–135, 143–145, 167–172`):

`--shadow-card`, `--shadow-composer`, `--shadow-raised`, `--shadow-pulse`, `--shadow-panel`, `--shadow-panel-soft`,
`--shadow-panel-raised`, `--shadow-panel-lg`, `--shadow-panel-left`, `--shadow-dialog`, `--shadow-sheet`,
`--shadow-toast`, `--shadow-menu`, `--shadow-grant`.

Examples: `--shadow-card: 0 1px 3px rgba(0, 0, 0, 0.06)` light / `rgba(0, 0, 0, 0.28)` dark;
`--shadow-panel: 0 24px 64px rgba(0, 0, 0, 0.16)` light / `rgba(0, 0, 0, 0.45)` dark.

### 1e. Breakpoints / custom variants (owner `globals.css`)

| Name | Definition | Line |
| --- | --- | --- |
| `--breakpoint-compact` | `721px` in `@theme` (so `max-compact:` is `<= 720px`) | 15 |
| `--breakpoint-wide` | `900px` in `@theme` | 16 |
| `@custom-variant dark` | `&:is(.dark *)` | 9 |
| `@custom-variant coarse` | `@media (pointer: coarse)` | 18 |
| `@custom-variant short-landscape` | `@media (max-height: 500px) and (orientation: landscape)` | 19 |
| `@custom-variant touch-or-compact` | `@media (pointer: coarse), (max-width: 720px), (max-height: 500px) and (orientation: landscape)` | 20 |

Enforcement: `web/tests/ux-regression.test.ts:186–196` computes WCAG contrast for `foreground/background`,
`card-foreground/card` and `muted-foreground/background` in **both** theme blocks and asserts `>= 4.5:1`. The
per-pair numbers quoted in `web/docs/design-system.md` §1 are **[doc-sourced]** (I did not recompute them).

---

## 2. BUILD PIPELINE

**Owner `web/build.mjs`** (script `"build": "node build.mjs"`, `web/package.json:16`). There is **no Vite, no
PostCSS config and no `tailwind.config.js`** — a path scan of `web/` returns only `web/config/*.config.ts`, which are
app configs (`build.config.ts`, `plugins.config.ts`, `registry.config.ts`, `host-modules.config.ts`,
`viewer.config.ts`, `fixtures.config.ts`), not bundler configs. Tailwind v4 is driven entirely from CSS via the
`@tailwindcss/cli ^4.3.5` dev dependency (`web/package.json`).

### 2a. JS/TS — esbuild (`web/build.mjs:46–67`)

```text
entryPoints: [resolve(root, "app.tsx")]   // 47  composition root (top-level app.tsx, outside core/)
bundle: true                               // 48
format: "esm"                              // 49
outdir: dist                               // 50  dist = resolve(client, "dist"), client = <web>/core/client (33)
splitting: true                            // 53  lazy chunk, e.g. mermaid
minify: true                               // 54
sourcemap: true                            // 55
jsx: "automatic"                           // 56
target: "es2022"                           // 57
alias: { "@": client }                     // 61
external: FIRST_PARTY_EXTERNALS            // 62  from ./load-registry.mjs (20)
metafile: true                             // 63
// 65–67  for each output path ending in "/app.js": assertBundleWithinBudget("app.js", bytes)
```

- Budget check: `import { assertBundleWithinBudget } from "./bundle-budget.mjs"` (`build.mjs:19`).
- The `@` alias matches `web/tsconfig.json` `paths` (`"@/*": ["./core/client/*"]` and
  `"@pi-web/host-ui": ["./core/client/host/ui.ts"]`). There is no bundler config file; the alias is the only mapping.
- Then, sequentially via `execFileSync`: `web/build-host-modules.mjs` (`build.mjs:69`) and
  `web/build-plugin-halves.mjs` (`build.mjs:70`).

### 2b. CSS — Tailwind CLI (`web/build.mjs:72–81`)

`tailwindBin = resolve(root, "node_modules", ".bin", "tailwindcss[.cmd]")` (`build.mjs:72`), then two invocations,
both `--minify`:

| Input (absolute, via `resolve`) | Output | Line |
| --- | --- | --- |
| `core/client/globals.css` | `core/client/dist/globals.css` | 73–77 |
| `templates/web-plugin/styles/tailwind.css` | `core/client/dist/gallery-pw.css` | 78–81 |

Content globs live **in the CSS**, not in JS:

- Host: `@import "tailwindcss" source(none);` (`globals.css:6`) disables automatic source detection; then
  `@source "./**/*.{ts,tsx}"` (`globals.css:7`), relative to `core/client`.
- Plugin kit: `@source "../**/*.{ts,tsx}"` (`templates/web-plugin/styles/tailwind.css:4`), relative to `styles/`.
- No `prefix()` anywhere, and `web/components.json:12` sets `"prefix": ""` — the host stylesheet is prefix-free.
  The `pw:` prefix belongs to the plugin kit only (§7).

### 2c. Copies, post-steps and versioning (`web/build.mjs:83–end`)

| Step | Source → destination | Line |
| --- | --- | --- |
| Hand-written shell stylesheet | `core/client/base.css` → `dist/app.css` | 84 |
| Plugin surface stylesheet | `core/client/plugin-system/plugins.css` → `dist/plugins.css` | 86 |
| Lightbox stylesheet | `node_modules/yet-another-react-lightbox/dist/styles.css` → `dist/lightbox.css` | 89–92 |
| File-viewer assets | `node_modules/.bin/file-viewer-copy-assets` → `dist/<FILE_VIEWER_ASSETS.outdir>` with `--renderers` | 98–101 |
| HTML | `core/client/index.html` → `dist/index.html` with placeholders filled | 83, then written after the import map is built |
| Build record | `dist/build.json` = `{ buildId, builtAt }` | near end of file |

The build's own header comment (`build.mjs:1–11`) lists only five outputs (`app.js`, `index.html`, `app.css`,
`globals.css`, `plugins.css`); `lightbox.css`, `gallery-pw.css`, the file-viewer assets and `build.json` are produced
by the code below the comment.

`index.html` carries two placeholders that must survive: `<!-- PI_WEB_IMPORT_MAP -->` (`index.html:8`) and
`<!-- PI_WEB_MODULE_PRELOAD -->` (`index.html:9`). They are replaced with a generated import map
(`registry.hostImportMap()`) and `modulepreload` links (`registry.hostPreloadUrls()`), each URL stamped with the
build id; the script throws if a placeholder is missing. Every emitted asset is hashed into `computeWebBuildId`
(`build/web-build-id.ts`), written to `dist/build.json`, and used by `versionHtmlAssets` / `withAssetVersion`
(`build/web-asset-version.ts`). The server reports the id on `/api/health` (`core/server/routes.ts:862`;
`core/server/client-build.ts:5`).

`dist/` is **created in place and never `rm -rf`'d** (`build.mjs:34–41`) — a workaround for the pi runtime's
recursive workspace file watcher, which throws `ENOENT: scandir .../client/dist` if the directory disappears.

### 2d. Reusing the pipeline in a second app

1. Copy `build.mjs`; keep the esbuild block verbatim except `entryPoints` (→ `src/main.tsx`) and `alias`
   (`{ "@": resolve(root, "src") }`).
2. Change the two Tailwind CLI inputs: `src/styles/globals.css` → `dist/globals.css`. Drop the `gallery-pw.css`
   invocation entirely for v1.
3. Delete the pi-specific imports and steps: `./bundle-budget.mjs` (`build.mjs:19`), `./load-registry.mjs`
   (`build.mjs:20` — supplies `FIRST_PARTY_EXTERNALS`, `hostImportMap`, `hostPreloadUrls`, `FILE_VIEWER_ASSETS`),
   the `jiti`-loaded `build/web-build-id.ts` + `build/web-asset-version.ts` (`build.mjs:19–24`),
   `build-host-modules.mjs`, `build-plugin-halves.mjs` (`69–70`) and `file-viewer-copy-assets` (`98–101`).
4. Keep: the `@import "tailwindcss" source(none)` + `@source` pair, the `--minify` CLI flags, the HTML
   placeholder → import-map step (if bundled the same way), and `build.json` + URL versioning — a CSS-only change
   must roll the id, which the reference learned the hard way.

---

## 3. COMPONENT INVENTORY

### 3a. UI primitives — owner `web/core/client/components/ui/` (22 files, shadcn "new-york", `web/components.json:3`)

All vendored copies (not imported from a shadcn package). Every one carries `data-slot="..."` and merges classes
with `cn()` from `web/core/client/lib/utils.ts` (clsx → tailwind-merge, no prefix, `lib/utils.ts:6–8`).

| Primitive | File | Prop / variant surface |
| --- | --- | --- |
| Button | `ui/button.tsx` | CVA `buttonVariants`. `variant`: default/destructive/outline/secondary/ghost/link; `size`: default (h-9) / sm (h-8) / lg (h-10) / icon (size-9); `shape`: default/pill; `asChild?: boolean` via Radix `Slot`. Every size adds `coarse:min-h-11 touch-or-compact:min-h-11`; `icon` also adds `touch-or-compact:min-w-11` (`button.tsx:25–30`). `React.ComponentProps<"button">`. Exports `Button`, `buttonVariants` (64). |
| Input | `ui/input.tsx` | CVA `inputVariants`. `variant`: default (bordered h-9, `touch-or-compact:min-h-11`) / bare (borderless `flex-1`, `min-h-10`). Native `<input>`, base class carries `text-base` (iOS zoom guard). Exports `Input`, `inputVariants` (36). |
| Textarea | `ui/textarea.tsx` | CVA `textareaVariants`. `variant`: default / mono (`font-mono`). `field-sizing-content min-h-16`, `md:text-sm`. Exports `Textarea`, `textareaVariants` (34). |
| Select | `ui/select.tsx` | Styled **native `<select>`** + `CaretDown` overlay (no Radix). `React.ComponentProps<"select">` only; `coarse:min-h-11 coarse:text-base max-md:text-base`. `data-slot="select-wrap"` / `"select"`. Exports `Select` (30). |
| Label | `ui/label.tsx` | `React.ComponentProps<"label">`; `data-slot="label"`. |
| Card | `ui/card.tsx` | `Card` (rounded-xl border bg-card text-card-foreground shadow-sm), `CardHeader`, `CardTitle` (h3), `CardContent`. No variants. |
| Badge | `ui/badge.tsx` | CVA `badgeVariants`. `variant`: default / secondary / success / warning / info / destructive / success-subtle / warning-subtle / info-subtle / destructive-subtle / outline (11). Exports `Badge`, `badgeVariants` (38). |
| Alert | `ui/alert.tsx` | `Alert` + `AlertDescription`. `variant`: default / warning / destructive; `role="alert"`. Exports `alertVariants` (33). |
| Dialog | `ui/dialog.tsx` | Native `<dialog>.showModal()`: focus, Esc, top-layer, visual-viewport bottom sheet. Props `open`, `onOpenChange`, `size`: default (560px) / wide (780px), `dismissible?`; sub-components `DialogHeader/Title/Description/Body/Footer/Close`; sheet behaviour via `touch-or-compact:*`. Exports `dialogVariants`. |
| Sheet | `ui/sheet.tsx` | Native `<dialog>.showModal()`. `side`: bottom (default) / responsive / right / left. `SheetHeader` variant default / plain, then `SheetTitle/Description/Body/Footer/Close`. Exports `sheetVariants`, `sheetHeaderVariants`. |
| Popover | `ui/popover.tsx` | Hand-built portal popover (no Radix); viewport-clamped via `--popover-top/left`, Escape + outside-pointer dismissal. `Popover({open?, defaultOpen?, onOpenChange?})`, `PopoverTrigger` (a Button), `PopoverContent({variant: default/menu, align: start/end, side: auto/top/bottom, sideOffset=6})`, `PopoverClose`. |
| DropdownMenu | `ui/dropdown-menu.tsx` | On `@radix-ui/react-dropdown-menu`: Root/Trigger/Portal/Content/Label/Group/Item/Sub/SubTrigger/SubContent/Separator; `Item` `variant: default/destructive`; `z-(--z-popover)`. |
| Tooltip | `ui/tooltip.tsx` | On `@radix-ui/react-tooltip`: Provider/Root/Trigger/Content(`sideOffset=4`), `z-(--z-popover)`. |
| ScrollArea | `ui/scroll-area.tsx` | On `@radix-ui/react-scroll-area`: `ScrollArea` + `ScrollBar(orientation)`, thumb `bg-border rounded-full`, bar `w-2.5` / `h-2.5`. |
| Separator | `ui/separator.tsx` | On `@radix-ui/react-separator`: `orientation: horizontal|vertical` (default horizontal), `decorative` (default true). |
| Checkbox | `ui/checkbox.tsx` | Native `<input type="checkbox">` with a fixed 16px box + `Check` icon. Props `checked`, `onCheckedChange`; coarse pointers get an invisible 44px hit area via `coarse:before:-inset-3.5`. |
| RadioGroup | `ui/radio-group.tsx` | Context over native radios. `RadioGroup({value, onValueChange, orientation: vertical|horizontal})`, `RadioGroupItem value`; indicator `size-2 rounded-full bg-primary`; coarse `-inset-3.5`. Exports `radioGroupVariants`. |
| Switch | `ui/switch.tsx` | Native `<button role="switch">`. Props `checked`, `onCheckedChange`. `switchVariants({checked, size})`; track 20x36 (`h-5 w-9`), thumb `translate-x-4` / `translate-x-0.5`; the component always passes `size: "coarse"`, whose `coarse:before:-inset-x-1 -inset-y-3` keeps the visual pill and expands the hit area. Exports `switchVariants`. |
| Tabs | `ui/tabs.tsx` | Hand-built WAI-ARIA tabs: `Tabs({value, defaultValue, onValueChange})`, `TabsList`, `TabsTrigger value`, `TabsContent value`; roles tablist/tab/tabpanel. |
| Collapsible | `ui/collapsible.tsx` | Hand-built disclosure replacing `<details>`: `Collapsible({open, defaultOpen, onOpenChange})`, `CollapsibleTrigger({variant: default|subtle})`, `CollapsibleContent`. |
| Toast | `ui/toast.tsx` | `ToastViewport` = `<output aria-live="polite">` anchored to the visual viewport at `z-(--z-toast)`; `Toast({variant: default|info|success|warning|destructive, onDismiss?})`. Exports `toastVariants`. |
| Skeleton | `ui/skeleton.tsx` | `animate-pulse rounded-md bg-muted`; `data-slot="skeleton"`. |

Primitives **not present** in the reference (would be net-new for `@dirijen/web`): Avatar, Accordion, Progress,
Table, Command, Sonner, Breadcrumb, NavigationMenu, Resizable (the shell uses `react-resizable-panels` directly,
`web/package.json`).

### 3b. Project components — owner `web/core/client/components/`

| Component | File | Prop surface |
| --- | --- | --- |
| Field | `components/Field.tsx` | Discriminated union: controlled `{label, hint?, error?, value, onChange, placeholder?, disabled?}` **or** children `{label, hint?, error?, children}`; clones the child to inject `id` / `aria-describedby` / `aria-invalid`. |
| IconButton | `components/IconButton.tsx` | `{label: string (required; doubles as the tooltip), variant?: default|outline|ghost|secondary (default ghost), children}`. Renders `Button size="icon"` inside Radix Tooltip (`delayDuration={400}`) and normalises the name via `icon-button-label.ts`. |
| StatusBadge | `components/StatusBadge.tsx` | `{tone: StatusTone, children}` → Badge variant through `components/status-badge-tone.ts` (success→success, warning→warning, danger→destructive, accent→outline, neutral→secondary; unknown→neutral). `StatusTone` is imported from `@pi-web/bridge/view` — the pi-specific coupling to remove. |
| EmptyState | `components/EmptyState.tsx` | `{title, hint?, icon?, action?}` — centred section, optional 48px circular muted icon chip, `text-ui-xl` title, `max-w-md` hint. |
| AppLink | `components/AppLink.tsx` | `{href, ...AnchorHTMLAttributes<HTMLAnchorElement>}` — SPA navigation through `navigation.ts`; defers to native behaviour for new tab / download / modified click. |
| Helpers | `components/section-class.ts`, `components/field-description-id.ts`, `components/icon-button-label.ts` | Pure helpers (section padding class, aria-describedby id, labelled icon name). |

Plugin-kit parity copies live in `web/templates/web-plugin/components/pi/`: `field.tsx`, `icon-button.tsx`,
`status-badge.tsx`, `status-badge-tone.ts`, `empty-state.tsx`, `field-description-id.ts`, `icon-button-label.ts` —
same props, `pw:`-prefixed classes, relative `../ui/*` + `../lib/utils` imports.

### 3c. Layout components — owner `web/core/client/components/layout/`

| Component | File | Surface |
| --- | --- | --- |
| PageShell | `layout/PageShell.tsx` | `{title, actions?, nav?, width?: "prose"|"full" (default prose), children}`. Also exports **ThemeControl** (light/dark/system dropdown). Compact header: `Sessions` AppLink + `app-title` `<h1>` + ThemeControl + actions. |
| PageNav | `layout/PageNav.tsx` | `{entries: readonly PageNavEntry[], activeId, className?}` — measured-fit destination row (`MAX_VISIBLE = 4`) with a "More" Popover overflow and a labelled "Back to sessions" control; re-exports `visibleNavEntries`, `NavFit`, `PageNavEntry`. |
| Section | `layout/Section.tsx` | `{title, children, padded?}` — heading + content wrapper. |
| page-nav-entries | `layout/page-nav-entries.ts` | Pure `visibleNavEntries(entries, activeId, fit)` fit algorithm; unit test beside it (`page-nav-entries.test.ts`). |

### 3d. App / shell components — owner `web/core/client/`

| Component | File | Role |
| --- | --- | --- |
| AppShell | `shell.tsx` | Whole app: header, transcript, composer, sidebar, plugin panel split, page routing, dialogs. ~1,140 lines. |
| SessionSidebar | `sidebar.tsx` | Session list, project grouping (`session-groups.ts`), search (`SEARCH_DEBOUNCE_MS = 200`, line 28), new-session, `session.sidebar` anchor slot. |
| Transcript | `transcript.tsx` | Reading column; tool / bash / thinking / markdown rows. |
| Composer | `composer.tsx` + `composer-chrome.tsx` | Prompt editor, chips (model / thinking / context), command palette, file mention, image paste. |
| Dialog surfaces | `dialogs.tsx`, `model-picker.tsx`, `model-settings-dialog.tsx`, `new-session-dialog.tsx`, `plugin-dialog.tsx`, `popups.tsx` | Model picker, `SettingsSurfaceDialog`, New session, plugin dialogs, Popups/banners/toast stack. |
| Auth / preview | `auth-gate.tsx`, `auth.ts`, `image-preview.tsx` | `AuthGate` login wrapper; `ImagePreviewProvider` (lightbox). |
| Plugin system | `plugin-system/*` (`slots.tsx`, `AnchorHost.tsx`, `ComponentOverrideHost.tsx`, `PluginSidePanel.tsx`, `panel-launcher.tsx`, `LoadingSpinner.tsx`, `plugins.css`) | Slot/anchor/override hosts, panel launcher + pinned rail, plugin stylesheet. |
| Gallery | `gallery/GalleryPage.tsx` (+ `gallery/GallerySections.tsx`, `gallery/GalleryPrimitivesSection.tsx`, `gallery/GalleryOverlaysSection.tsx`) and the route entry `web/gallery-entry.tsx` (outside `core/client`) | `/__ui-gallery` preview with five tabs: **Foundations**, **Motion**, **Host Primitives**, **Plugin Kit (pw:)**, **Embeds** (`gallery/GalleryPage.tsx:50–64`). |

---

## 4. LAYOUT & SHELL

**Shell owner `web/core/client/shell.tsx` (component `AppShell`).** Root structure `app-shell` → `app-body`
(`shell.tsx` return block; `base.css` `.app-shell` / `.app-body`).

### 4a. Wide layout (>= 900px, `wide = !compact`)

`react-resizable-panels` `<Group orientation="horizontal">` of two or three `Panel`s (`shell.tsx`, wide branch):

| Panel id | Default / min / max | Notes |
| --- | --- | --- |
| `sessions` | `18` / `11` / `30` | only rendered when `sidebarOpen` |
| `main` | min `18` (`CHAT_MIN_PERCENT`), `collapsible`, `collapsedSize="0"`, `collapsedThreshold="10"` | chat column; `onResize` marks `chatCollapsed` below 0.5% |
| `side` | `32` / `22` / `86` (`SIDE_PANEL_MAX_PERCENT`) | only when `openPanelPluginId !== null` |

The resize `Separator` carries `data-ui="resize-handle"` and an `aria-label`. The split persists via
`core/client/shell-layout.ts` — `localStorage` key `pi-web-minimal:shell-layout:v1`, versioned
`{ version: 1, sizes: { [id]: percent } }`, tolerant on read (a corrupt/partial record is rejected whole).

### 4b. Compact layout (<= 720px, or <= 500px height in landscape)

The decision is `core/shared/responsive.ts` `isCompactViewport(width, height, orientation)` with
`COMPACT_VIEWPORT_WIDTH = 720` and `SHORT_LANDSCAPE_HEIGHT = 500`; the shell derives `orientation` from the
`(orientation: landscape)` media query. Compact mode:

- Sidebar becomes a left overlay drawer: `.app-sidebar-wrap` (fixed, `transform: translateX(-100%)`, `z-index: 60`)
  + `.app-sidebar-scrim` (fixed, `background: var(--scrim)`, `z-index: 55`) inside `@media (max-width: 720px)`
  (`base.css:543` block; z-indexes at `base.css:566` and `base.css:580`). The wrap gets `inert` + `aria-hidden`
  while closed.
- The plugin side panel becomes an overlay: `.app-side-panel-scrim` (z-index 55) beside `.app-side-panel` (fixed,
  `z-index: 60`, `width: min(380px, 88vw)`, `box-shadow: var(--shadow-panel-left)`) — styled in
  **`core/client/plugin-system/plugins.css:441` (base) and `:577` (compact media query)**, not in `base.css`.
- Crossing wide → compact closes both panels (`shell.tsx` resize / orientationchange handler).

### 4c. Main column order (`app-main`)

`app-header` (sidebar toggle + project title/caption + session anchor slot + `StatusChips` + `ThemeControl` +
`PanelLauncher` + header anchor) → `UiPromptBanner` / `ReloadingBanner` / region-conflict notice → plugin
`SlotHost`s `top` and `center` → anchor `chat.before` → **`app-transcript-frame`** (`position: relative`; holds the
scroller, the jump-to-latest button and the floating `SlotHost`) → `app-transcript` (the reading column) → anchor
`chat.after` → `EditorWidgets` (above editor) → anchor `chat.composer` → `Composer` → `EditorWidgets` (below editor)
→ `SlotHost` `bottom`. `Transcript` is keyed by the selected session id.

### 4d. Reading column (`base.css`)

`.app-transcript-inner` is `max-width: var(--chat-content-max-width)` (800px), `margin: 0 auto`, a flex column with
`gap: var(--ui-space-6)`. `.msg-user` is `align-self: flex-end`, `max-width: 85%`, `border-radius: 12px`,
`background: var(--bg-input)`. `.msg-assistant` is `width: 100%` with `line-height: 1.7`. Tool / bash / thinking rows
are unboxed inline rows (`.msg-toolcall*`, `.msg-bash*`, `.msg-thinking*`), not cards.

### 4e. Nav model

Built-in and plugin pages share one `PageShell`. `PageNav` measures destinations against the available width
(`ResizeObserver` + `visibleNavEntries`, `MAX_VISIBLE = 4`) and overflows into a "More" popover, with a labelled
"Back to sessions" control always first. The root chat is routed by `shell.tsx`; plugin pages by `/plugins/:id`
(`plugin-page-route.ts`).

### 4f. Touch targets and compact-input rules

- Primitives: `coarse:min-h-11 touch-or-compact:min-h-11` on every Button size, plus `touch-or-compact:min-w-11` on
  `icon` (`ui/button.tsx:25–30`).
- Invisible hit-area pseudo-elements: Checkbox `coarse:before:-inset-3.5` (`ui/checkbox.tsx`), RadioGroup item
  `coarse:before:-inset-3.5` (`ui/radio-group.tsx`), Switch `coarse:before:-inset-x-1 coarse:before:-inset-y-3`
  (`ui/switch.tsx`) — the visuals stay 16px / 20x36 while the target is 44px.
- Shell: `.app-sidebar-close` is `min-width: 44px; min-height: 44px` (`base.css`). `.msg-toolcall-details-toggle` is
  `min-height: 28px` by default and becomes `min-width: 44px; min-height: 44px` **only inside** the
  `@media (max-width: 720px)` block at `base.css:1211`. `.app-sidebar-toggle` is 30x30 (`base.css:543` block).
- Compact inputs keep >= 16px text to prevent iOS zoom: `Input` base carries `text-base`; `Select` carries
  `coarse:text-base max-md:text-base`; `Textarea` uses `md:text-sm` (16px below `md`).
- `web/tests/ux-regression.test.ts:111` asserts "compact controls keep 44px targets".

---

## 5. THEME (light/dark)

**Owner `web/core/client/theme.ts`** (with the pre-paint script in `web/core/client/index.html`). The single visual
hook is `.dark` on `<html>`.

- Types: `Theme = "light" | "dark"`, `ThemePreference = Theme | "system"`.
- Storage key: `THEME_STORAGE_KEY = "pi-web-theme"` (`theme.ts:9`). An explicit light/dark choice is persisted;
  choosing **system removes the key** and follows `prefers-color-scheme`.
- `LIGHT_QUERY = "(prefers-color-scheme: light)"`, `DARK_CLASS = "dark"` (`theme.ts:11–12`).
- API: `storedThemePreference()`, `systemTheme()`, `resolveTheme(pref, system)`, `activeTheme()`,
  `subscribeTheme(listener)` (MutationObserver on the `<html>` class, `theme.ts:36`), `applyTheme(theme)`,
  `setThemePreference(pref)`, `initTheme()`.
- **Pre-paint**: the inline script at `index.html:10–25` reads the same key and toggles `.dark` on `<html>` before the
  stylesheets load, so the first painted frame already has the right tokens. `app.tsx` calls `initTheme()` before
  React renders (`app.tsx:21`). `theme.test.ts` pins the storage key, media query and class so the two cannot drift.
- `color-scheme` (not `--color-scheme`): `base.css:6` (`:root`, light), `base.css:34` (`.dark`), `globals.css:209`
  (`.dark`), plus `<meta name="color-scheme" content="dark light">` at `index.html:6`.
- **Theme control UI**: `ThemeControl` in `components/layout/PageShell.tsx` — a Radix DropdownMenu with
  Light / Dark / System and `Sun` / `Moon` / `Monitor` from `@phosphor-icons/react`.
- Embed theme contract (`web/docs/design-system.md` §5, **[doc-sourced]**, cross-checked where noted): Mermaid
  subscribes via `subscribeTheme` and re-inits with `theme: "dark"|"default"` (`theme.test.ts:194` asserts the
  `markdown.tsx` subscription); the image lightbox uses `--yarl__color_backdrop` / `--yarl__color_button`;
  CodeMirror colours only through `--code-*`; `@pierre/diffs` registers a `"pi-web"` variable theme; `FileViewer`
  intentionally fixes light ("documents render as paper").

---

## 6. ASSETS / FONTS / ICONS

- **Fonts**: 100% system font stacks — no `@font-face`, no `.woff`, no web-font loading anywhere in
  `web/core/client` (grep for `@font-face|.woff|fonts.` returns nothing). `--ui-font-sans` is applied to `body`
  (`base.css:48`) with `font-size: var(--ui-text-lg)` (`base.css:49`); `--ui-font-mono` / `--font-mono` is used for
  code, diffs, SHA/path metadata and the `.app-title` / `.app-empty-mark` brand glyphs. A copy therefore needs no font
  assets.
- **Icons**: `@phosphor-icons/react` (`^2.1.10`) is the only icon library, used as React components with `size={n}`
  and `aria-hidden` (e.g. `X`, `Check`, `CaretDown`, `CaretLeft`, `SidebarSimple`, `Sun/Moon/Monitor`).
  `lucide-react` is explicitly disallowed (`web/docs/ui-ux-guidelines.md:22`). Two caveats found while verifying:
  - the guidelines name the package `phosphor-react-sc`; the code and every `package.json` use
    **`@phosphor-icons/react`**, so the guideline text is stale;
  - `web/package.json` does **not** declare `@phosphor-icons/react` itself — the plugin workspaces
    (`plugins/*/package.json`) and the template do, and `web/package.json` workspaces include `plugins/*`, so npm
    hoists it into `web/node_modules`. A standalone `@dirijen/web` should declare it directly;
  - `web/components.json` has **no** `iconLibrary` key; only `web/templates/web-plugin/components.json` sets
    `"iconLibrary": "phosphor"`.
- Icon-only controls must be `IconButton`, or carry `aria-label` + tooltip/title.
- **Images**: `core/client/image-preview.tsx` exports `ImagePreviewProvider` + a lightbox built on
  `yet-another-react-lightbox` (own `lightbox.css`, themed via the `--yarl__*` tokens). Inline images use `.msg-image`
  (`max-width: min(320px, 100%)`, `max-height: 240px`, `cursor: zoom-in`). No app-owned raster assets; the brand "pi"
  mark is a mono text glyph (`.app-empty-mark`, `.app-title`).
- **Documents/diagrams**: Mermaid v12; `react-markdown` + `remark-gfm` for markdown; CodeMirror 6 + `highlight.js`
  for code (colour only through `--code-*`); `@pierre/diffs` 1.7.1 for diffs.
- **Public assets**: everything is served from `core/client/dist/`. `index.html` links `/globals.css`, `/app.css`,
  `/lightbox.css`, `/plugins.css` (`index.html:26–29`) and `/app.js` as `type="module"` (`index.html:33`). Exactly one
  HTML entry.

---

## 7. PREFIX MECHANISM (`pw:`)

**Owner `web/templates/web-plugin/styles/tailwind.css`** plus each plugin's `lib/utils.ts`.

Why it exists: a plugin ships its own Tailwind CSS into a page that already runs the host's Tailwind layer. Shared
class names would collide in both directions (a plugin `p-2` redefining host `p-2`), and the plugin's `@source` scan
would emit utilities the host already emitted. `pw:` namespaces every plugin utility.

How it works (verified in `templates/web-plugin/styles/tailwind.css`):

- Imports Tailwind **with a prefix and without preflight/base** (`tailwind.css:2–3`):
  `@import "tailwindcss/theme.css" layer(theme) prefix(pw);` and
  `@import "tailwindcss/utilities.css" layer(utilities) source(none);` — no `@layer base`, no token definitions, no
  preflight. Tokens are read from the host via `var(--...)`.
- Re-declares `@theme inline { --color-*: var(--*) ... }` plus radius / text / shadow / duration / z bridges
  (`tailwind.css:11–77`) so `pw:bg-primary`, `pw:text-ui-md`, `pw:shadow-panel` resolve to the **host's** variables at
  runtime.
- Mirrors the host's custom variants and adds two more (`tailwind.css:5–10`): `dark`, `coarse`, `short-landscape`,
  `compact-up` (`@media (min-width: 721px)`), `touch-or-compact`, `wide` (`@media (min-width: 900px)`). The host does
  not define `compact-up` / `wide` as variants (it uses the `@theme` breakpoints), so the kit declares them as plain
  media variants — CSS cannot import the host's `@theme`.
- Every plugin component class is `pw:`-prefixed (e.g. `templates/web-plugin/components/ui/button.tsx:13,17`).
- The class merger must know the prefix: each plugin's `lib/utils.ts` calls `extendTailwindMerge({ prefix: "pw" })`
  (`templates/web-plugin/lib/utils.ts:6`) — without it `pw:p-2 pw:p-4` would keep both classes.
- Imports inside the kit are relative (`../ui/*`, `../../lib/utils`), never `@/...`, because `web/tsconfig.json` maps
  `@/*` to `core/client` — an `@/` import in a plugin would silently resolve to host code.
- **Install / isolation**: a compiled plugin stylesheet is injected at runtime by `installBrowserStyles(id, css)`
  (`web/core/client/host/ui.ts:104`), which creates a `<style>` element, sets `style.dataset["piPluginStyles"] = id`
  (emitted as `data-pi-plugin-styles="<id>"`), appends it to `document.head`, and returns a remover for unmount.
  First-party plugins call it with their bundled Tailwind string (e.g. `web/plugins/files/browser/index.ts:15`).
- **The host stylesheet is prefix-free**: `components.json` `"prefix": ""` and no `prefix()` in `globals.css`, so
  `dist/globals.css` + `dist/app.css` + `dist/plugins.css` need no `pw:`. The `pw:` kit is a *separate, optional*
  stylesheet (`templates/web-plugin/styles/tailwind.css` → `dist/gallery-pw.css`). A standalone `@dirijen/web` that
  ships no out-of-tree plugin surface can keep **host-only, prefix-free** CSS and skip `pw:` entirely.

---

## 8. REUSE RECOMMENDATION for a standalone `@dirijen/web`

Assumptions: no `pi` dependency, no plugin marketplace in v1, Tailwind v4 + React 19, the same bundled-by-esbuild
approach. "Copy verbatim" = lift the file with only path/import fixups.

| Area | Verdict | Justification |
| --- | --- | --- |
| **1a shadcn palette tokens** (`globals.css` `:root`/`.dark`) | **Copy verbatim** | Self-contained hex + CSS vars, no pi coupling. This is the look. |
| **1b semantic status tokens** | **Copy verbatim** | Pure values; `Badge` / `Alert` / `Toast` / `StatusBadge` depend on them. |
| **1c code/diff tokens** | **Copy verbatim** | Needed for transcript code and diffs; no coupling. |
| **1d host type/space/radius/z/motion/shadow tokens** | **Copy verbatim** | Generic. The trailing `--yarl__*` and `--git-panel-*` lines can be dropped if those libraries are not used. `--file-viewer-*` is **not** in `globals.css` at all (the files plugin sets it as shadow-DOM custom properties), so there is nothing to strip. |
| **`@theme inline` bridge + `@custom-variant` block** (`globals.css:326–438`) | **Copy verbatim** | This is what makes `bg-*` / `text-ui-*` / `z-(--z-popover)` utilities work in v4. |
| **`base.css`** | **Adapt** | Keep the `:root` alias map (`base.css:3–29`), `body`, `#root`, `.app-shell/.app-body/.app-main/.app-transcript/.msg-*` and the `.app-sidebar-*` shell rules; drop auth / tree / dialog-picker / plugin one-offs that v1 does not have. |
| **`build.mjs` (esbuild + Tailwind CLI)** | **Adapt** | Keep the structure, the `@` alias and both CLI calls; replace the `app.tsx` entry and drop the plugin-halves / gallery-pw / import-map / file-viewer steps. No Vite needed. |
| **`components.json`** (`new-york`, neutral, `cssVariables: true`, `prefix: ""`) | **Copy verbatim + add `iconLibrary`** | The host file has no `iconLibrary` key; the plugin template sets `"phosphor"`. Add it explicitly. |
| **`lib/utils.ts`** (`cn` = clsx → tailwind-merge) | **Copy verbatim** | Three lines, no coupling, prefix-free for the host. |
| **UI primitives** (`components/ui/*.tsx`, 22 files) | **Copy verbatim** | Vendored shadcn copies; each imports only `@/lib/utils` (plus Radix / Phosphor). No project coupling. |
| `Select`, `Checkbox`, `Switch`, `RadioGroup`, `Dialog`, `Sheet`, `Popover`, `Tabs`, `Collapsible`, `Toast` | **Copy verbatim** | Hand-vendored over native elements / Radix; the native-dialog + 44px touch-area work is the valuable, hard-won part. |
| `Card`, `Badge`, `Alert`, `Input`, `Textarea`, `Label`, `Skeleton`, `Separator`, `ScrollArea`, `Tooltip`, `DropdownMenu` | **Copy verbatim** | Trivial, low-risk. |
| **`Field`, `IconButton`, `StatusBadge`, `EmptyState`** | **Adapt** | `StatusBadge` imports `StatusTone` from `@pi-web/bridge/view` — retype locally; `AppLink` depends on `navigation.ts`. |
| **Layout** (`PageShell`, `PageNav`, `Section`) | **Adapt** | Keep the page-chrome look; `PageShell` imports `theme.ts` + `AppLink` — rewire to the new theme/nav. `PageNav`'s fit logic (`page-nav-entries.ts`) is reusable as-is. |
| **Shell** (`shell.tsx`) | **Rebuild** | ~1,140 lines of pi-specific plugin slots, anchors, region overrides, visual-viewport handling, panel launcher and pinned rail. Keep only the three-region skeleton (header / transcript / composer) and the resizable split idea. |
| **Plugin system** (`plugin-system/*`, `plugins.css`, slots/anchors/hosts) | **Rebuild / drop** | No marketplace in v1. Drop entirely; the compact side-panel overlay CSS lives here, so re-add that block if a panel returns. |
| **Sidebar** (`sidebar.tsx`) | **Adapt** | The visual language (title, new, search, grouped rows, status subtitle/animation) is reusable; the data layer (`use-session.ts`, `/api/sessions`) is pi-specific. |
| **Transcript** (`transcript.tsx` + markdown/tool rows) | **Adapt** | The reading column and the `.msg-*` row styles in `base.css` are the core chat look — reuse. Strip pi-specific tool renderers. |
| **Composer** (`composer.tsx`, `composer-chrome.tsx`) | **Adapt** | The visual grammar (chips, palette, mention, image paste) is reusable; command wiring is pi-specific. |
| **Dialogs** (`dialogs.tsx`, `model-picker.tsx`, `model-settings-dialog.tsx`, `new-session-dialog.tsx`, `plugin-dialog.tsx`, `popups.tsx`) | **Adapt / rebuild** | Model/settings pickers map onto a harness-agnostic model/agent-settings surface; the plugin-dialog layer is a drop. |
| **Theme** (`theme.ts`, pre-paint script, `ThemeControl`) | **Copy verbatim** | Fully generic; only the storage key name (`pi-web-theme`) should change. |
| **Fonts / icons** | **Copy verbatim** | System stacks = no assets; standardise on `@phosphor-icons/react`, declared directly. |
| **`shared/responsive.ts` + `shell-layout.ts`** | **Copy verbatim** | Pure, tested, harness-agnostic (compact viewport rule + persisted split). |
| **`pw:` plugin kit** (`templates/web-plugin/*`) | **Rebuild only if needed** | v1 without a plugin marketplace can ship host-only, prefix-free CSS and skip `pw:` entirely. Keep the pattern in mind if an extension API lands later. |
| **Build budget check** (`bundle-budget.mjs`) + build identity | **Adapt** | Useful guardrails; the numbers are reference-specific. |

### Net-new the reference gives you for free

System font stack (no font pipeline), native-`<dialog>` modals with compact bottom-sheet behaviour, 44px coarse touch
areas baked into the primitives, one z-index / duration / easing / elevation scale, a pre-paint theme flash guard, and
a WCAG-checked neutral palette. Those are the reasons to copy rather than re-derive.

---

## Verification

Every section was re-opened against source in this revision. Per section:

| Sec | Source files re-opened | What changed vs. the previous draft |
| --- | --- | --- |
| 1 | `web/core/client/globals.css` (read in full; tokens re-grepped with line numbers), `web/core/client/base.css` (head + compact blocks), `web/docs/design-system.md`, `web/README.md:45–60`, `web/tests/ux-regression.test.ts` | Corrected line numbers: `--subtle-foreground` 109/218 (was ~113/~220), `--scrim` 110/219, `--brand` 173/**269** (dark was missing). Filled in `--positive*` (153–158/249–254), `--status-warning*` (159–160/255–256) and `--danger-*` (161–166/257–262) with exact values and lines (previously `—`/"emerald tints"). Added line numbers to the code/diff table, the `--mask-solid` / `--diagram-*` / `--yarl__*` derivations, the elevation-shadow ranges, `globals.css:209` `color-scheme: dark`, `base.css:3–29` for the alias block, and the `base.css:28` shadowing of `--code-punctuation`. Noted that reduced motion does **not** zero `--duration-instant` (already 0). Replaced the vague contrast claim with the exact test (`web/tests/ux-regression.test.ts:186–196`) and marked the doc's per-pair ratios `[doc-sourced]`. |
| 2 | `web/build.mjs` (read in full), `web/package.json`, `web/tsconfig.json`, `web/components.json`, `web/core/client/globals.css`, `web/templates/web-plugin/styles/tailwind.css`, `web/core/client/index.html`, `web/core/server/routes.ts`, `web/core/server/client-build.ts`; path scan for `vite.config.*` / `postcss.config.*` / `tailwind.config.*` under `web/` | Corrected the output-comment range to `build.mjs:1–11` (was 7–13) and noted it lists only 5 of the emitted files. Added `build-host-modules.mjs` (69), `build-plugin-halves.mjs` (70), the `file-viewer-copy-assets` step (98–101), the lightbox copy (89–92), `load-registry.mjs` (20), the `jiti`-loaded `build/web-*.ts` (19–24) and the `dist`-never-deleted rationale (34–41). Clarified that the `@` alias is the only module mapping and that the only `*.config.ts` files under `web/` are app configs. |
| 3 | all 22 `web/core/client/components/ui/*.tsx`, `web/core/client/components/{Field,IconButton,StatusBadge,status-badge-tone,EmptyState,AppLink}` + helper `.ts`, `web/core/client/components/layout/*`, `web/core/client/{shell,sidebar,transcript,composer,composer-chrome}.tsx`, `web/core/client/gallery/*`, `web/gallery-entry.tsx`, dir listings of `components/ui` and `components/pi` | Corrected the gallery entry path to `web/gallery-entry.tsx` (outside `core/client`), named the five tabs and the extra gallery files, and recorded `IconButton`'s actual default variant (ghost) and that `label` is both accessible name and tooltip. Verified every variant list against its CVA (Button sizes, Badge's 11, Dialog `size`, Sheet `side`, Toast, Switch's always-`coarse`, Textarea, Input). Added `lib/utils.ts:6–8` and the 22-file count. |
| 4 | `web/core/client/shell.tsx` (read in full), `web/core/client/base.css` (compact block 543–611, `.msg-*`), `web/core/client/plugin-system/plugins.css:430–600`, `web/core/shared/responsive.ts`, `web/core/client/shell-layout.ts`, `web/core/client/use-visual-viewport.ts`, `web/core/client/plugin-system/{pin-policy,pinned-rail}.ts` | Fixed the side-panel overlay scrim ownership: `plugin-system/plugins.css:441` / `:577`, **not** `base.css`. Corrected the touch-target claim: `.msg-toolcall-details-toggle` is 28px and reaches 44px only inside `@media (max-width: 720px)` (`base.css:1211`); `.app-sidebar-toggle` is 30x30. Added the exact panel default/min/max values, the session `key`, the full `app-main` order and the compact-orientation derivation. |
| 5 | `web/core/client/theme.ts`, `web/core/client/index.html`, `web/core/client/theme.test.ts`, `web/core/client/base.css`, `web/core/client/globals.css`, `web/core/client/components/layout/PageShell.tsx`, `web/docs/design-system.md` §5 | Corrected the pre-paint script range to `index.html:10–25` (was 15–29). Renamed `--color-scheme` to the real `color-scheme` property and listed all four locations. Added the `theme.ts` line anchors and `theme.test.ts:194`; marked the §5 embed list `[doc-sourced]`. |
| 6 | grep for `@font-face|.woff|fonts.` over `web/core/client`; `web/core/client/base.css`; `web/plugins/*/package.json`; `web/templates/web-plugin/package.json`; `web/package.json`; `web/components.json`; `web/templates/web-plugin/components.json`; `web/docs/ui-ux-guidelines.md`; `web/core/client/image-preview.tsx`; `web/core/client/globals.css` | Corrected the icon story: the library is `@phosphor-icons/react`; the guideline's `phosphor-react-sc` is stale; the host `components.json` has **no** `iconLibrary` key (only the plugin template does); and `web/package.json` does not declare the icon package directly — it is hoisted from the plugin workspaces. Added the lightbox token names. |
| 7 | `web/templates/web-plugin/styles/tailwind.css`, `web/templates/web-plugin/lib/utils.ts`, `web/templates/web-plugin/components/ui/button.tsx`, `web/templates/web-plugin/components.json`, `web/core/client/host/ui.ts:104`, `web/plugins/files/browser/index.ts`, `web/core/client/globals.css`, `web/components.json` | Clarified that the kit adds two variants the host does not define (`compact-up`, `wide`) because the host expresses those as `@theme` breakpoints. Matched the exact import lines (`tailwind.css:2–3`), the bridge range (11–77) and `installBrowserStyles`' real DOM behaviour (`dataset["piPluginStyles"]` → `data-pi-plugin-styles`, `document.head.append`, returns a remover). Confirmed the host stylesheet is prefix-free. |
| 8 | synthesis of the files above; no new sources | Corrected the shell size estimate (`shell.tsx` ≈ 1,140 lines, not "700+"). Removed the claim that `--file-viewer-*` tokens live in `globals.css` (they do not). Added `lib/utils.ts` as a copy-verbatim row, the `iconLibrary` gap for `components.json`, and the note that the compact side-panel overlay CSS lives in `plugins.css`. |

Nothing in the body remains marked **UNVERIFIED**: every value, path and line number above was read or grepped
directly, except the items explicitly marked `[doc-sourced]` (`design-system.md` §1 contrast ratios and §5 embed
contract, and the `ux-regression` test descriptions where I read the test file but not its runtime output).

