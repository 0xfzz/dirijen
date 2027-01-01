# `@dirijen/plugin-annotation`

> Optional image-annotation toolkit for Dirijen plugins: geometry, history, canvas editor, and
> prompt serialization. Never imported by `@dirijen/web` or `@dirijen/web-sdk`.

Plugins that capture screenshots (for example [`virtual-browser`](../../plugins/virtual-browser/README.md)
and [`virtual-android`](../../plugins/virtual-android/README.md)) need the same annotated-image
flow: draw marks over a screenshot, export a PNG, attach it to the composer, and send structured
context with the prompt. This package owns that shared model and UI; surface-specific target
metadata and filenames stay in each plugin.

## Exports at a glance

| Area | Key exports | Notes |
|---|---|---|
| Snapshot & mark model | `AnnotationMark` (`arrow`, `rect`, `ellipse`, `freehand`, `text`), `AnnotationSnapshot`, `AnnotationAttachment`, `AnnotationSurfaceAdapter`, `AnnotationColor` | Generic over the plugin's target and surface string; colors resolve from host design tokens. |
| Mark kinds | `MARK_KIND_SPECS`, `registerAnnotationMarkKind`, `markKindSpec`, `AnnotationMarkKindSpec`, `createAnnotationMark`, `resizeAnnotationMark` | One declarative registry drives normalization, bounds, hit testing, translation, serialization attrs, descriptions, labels, drawing, meaningfulness, creation, and resize; custom kinds register without editing switches. |
| Context & mentions | `renderAnnotationContext`, `buildAnnotationMention`, `describeAnnotationMark`, `assertAnnotationAttachmentPath`, `annotationFileStamp`, `safeAnnotationFilePart`, `ANNOTATION_BLOCK_SCHEMA`, `buildAnnotationBlock`, `parseAnnotationBlock`, `serializeAnnotationBlock` | Serializes and parses one shared `<dirijen_annotation>` block schema; attachment paths must satisfy `normalizeWorkspaceAttachmentPath` and stay under `ATTACHMENT_WORKSPACE_DIR` from `@dirijen/web-sdk/contracts` (currently `.ansambel/attachments/`, the legacy workspace attachment directory; the canonical server state root is `.dirijen`). |
| Geometry & history | `mapDisplayPointToSource`, `normalizeAnnotationMark`, `annotationMarkBounds`, `hitTestAnnotationMarks`, `translateAnnotationMark`, `createAnnotationHistory` / `commitAnnotationHistory` / `undoAnnotationHistory` / `redoAnnotationHistory`, `DEFAULT_HIT_TOLERANCE` | Pure helpers; undo history is bounded (default 100 entries); hit-test tolerance has one exported default. |
| Editor UI | `AnnotationEditor`, `AnnotationEditorProps`, `AnnotationApplyInput`, `AnnotationEditorHeader`, `DEFAULT_ANNOTATION_TOOL`, `DEFAULT_ANNOTATION_COLOR`, `DEFAULT_ANNOTATION_STROKE_WIDTH`, `ANNOTATION_CANVAS_CLASS` | Source-pixel canvas, PNG export, token-based palette, keyboard shortcuts (`V/A/R/O/P/T`). `ANNOTATION_CANVAS_CLASS` is a stable marker class (`dirijen-annotation-canvas`); layout/touch/selection styles are Tailwind v4 utility classes in the components. The package ships no CSS, so those utilities are emitted only when a Tailwind build scans `packages/plugin-annotation/src` (the host `globals.css` includes that `@source`; external plugin builds need equivalent source coverage or host CSS). Internally split into state reducer, shortcut, image, measurement, renderer, pointer, and PNG-export hooks. |
| Browser ports | `AnnotationEditorPorts`, `ImageLoaderPort`, `PngEncoderPort`, `CanvasRendererPort`, `CanvasMeasurementPort`, `KeyboardPort`, `IdGeneratorPort`, `ColorResolverPort`, `TimestampFormatterPort`, `createDomAnnotationEditorPorts`, `resolveAnnotationEditorPorts` | Optional `ports` prop on `AnnotationEditor`; DOM adapter is the default, and fakes make image load/export/render/measurement/shortcuts testable without browser globals. |
| Screenshot flow & runtime | `useAnnotatedScreenshot`, `usePluginApi`, `createPluginApi`, `pluginApiBase`, `IdleController`, `PluginMediaState`, `PluginMediaStatus`, `clampNumber`, `DEFAULT_PLUGIN_IDLE_MINUTES`, `MAX_PLUGIN_IDLE_MINUTES` | Shared capture → annotate → upload → attach hook parameterized by target/filename/reference callbacks, plus server/client runtime utilities reused by media plugins. |
| Host tool locator | `HostToolLocator`, `createHostToolLocator`, `HostToolEnv`, `HostToolFs`, `platformCandidates` | Injected env/fs discovery primitives for plugins that locate host binaries (`chromium`, `adb`, `scrcpy`); plugins supply data-driven OS candidate tables and PATH/PATHEXT/cache checks stay testable with fakes. |
| Reference UI | `buildAnnotationReference`, `parseAnnotationReferenceData`, `annotationReferenceInfoOf`, `annotationSurfaceLabel`, `recoverAnnotationReferenceFromBlock`, `annotationPromptReferenceKind`, `registerAnnotationPromptReferenceKind`, `registerAnnotationReferenceUi`, `AnnotationReferenceChipContent`, `AnnotationReferencePreview` | Registers the annotation prompt-reference kind/UI once (ref-counted across active plugins) and renders composer/transcript chips with previews; includes legacy inline-block recovery. |

## Entry points

| Import | For |
|---|---|
| `@dirijen/plugin-annotation` | the browser: the editor and everything below |
| `@dirijen/plugin-annotation/server` | plugin servers: prompt references, input registry, host tools, no UI code |
| `@dirijen/plugin-annotation/runtime` | code built for both sides: media states, clamping, idle cleanup |

A server that imports the package root loads React and the icon library;
`bun run check:server-bundles` fails on that.

## Mark kinds

Every mark-type behavior lives in `MARK_KIND_SPECS` as a single `AnnotationMarkKindSpec` registry keyed
by `mark.type`. Each spec provides `normalize`, `bounds`, `hitTest`, `translate`, `attrs`, `describe`,
`label`, `draw`, `meaningful`, `create`, and `resize` (plus optional `text` access for inline editing).
Built-in specs are compile-time checked against `AnnotationMark`; add a new kind without touching any
switch by registering its spec:

```ts
import { registerAnnotationMarkKind } from '@dirijen/plugin-annotation';

// Each spec supplies normalize, bounds, hitTest, translate, attrs, describe, label,
// draw, meaningful, create, and resize (plus optional text editing access).
const unregister = registerAnnotationMarkKind('diamond', diamondSpec);
// unregister() removes the kind (useful in tests or plugin teardown)
```

## Use it

The package declares peer dependencies on `@dirijen/web-sdk`, `react`, and `react-dom`. Its
editor and reference UI components also import `@phosphor-icons/react`; that package is
currently declared only as a devDependency (not a peer), so the host/plugin build must supply
it through workspace/host module resolution (the host web package includes it). A wrapper
plugin adapts the generic editor to its own target metadata (inject `ports` only when you need
non-DOM surfaces or test doubles):

```tsx
import {
  type AnnotationApplyInput,
  AnnotationEditor,
  type AnnotationEditorProps,
} from '@dirijen/plugin-annotation';

type Props = Omit<AnnotationEditorProps<MyTarget, 'my-surface'>, 'surface' | 'header' | 'canvasDataSlot' | 'canvasAriaLabel' | 'canvasClassName'>;

export function MyAnnotationEditor(props: Props) {
  return (
    <AnnotationEditor<MyTarget, 'my-surface'>
      {...props}
      surface="my-surface"
      header={(target) => ({ heading: 'Annotate screenshot', metaTitle: target.title, metaText: target.url })}
      canvasDataSlot="my-annotation-canvas"
      canvasAriaLabel="Annotated screenshot canvas"
      canvasClassName="my-annotation-canvas"
    />
  );
}
```

Register the reference UI once from the plugin's client entry so annotation mentions render in
the composer/transcript:

```ts
import { registerAnnotationReferenceUi } from '@dirijen/plugin-annotation';
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';

export function activate(sdk: ClientPluginSdk) {
  return registerAnnotationReferenceUi(sdk);
}
```

See `plugins/virtual-browser/src/annotation/` and `plugins/virtual-android/src/annotation/` for
complete working surfaces: their capture hooks use `useAnnotatedScreenshot` with target/filename/mention
callbacks, their canvases share `ANNOTATION_CANVAS_CLASS`, and both plugins register the prompt-reference kind
and UI through the ref-counted helpers.

## Boundaries

- `src/` is plugin infrastructure: it never runs on the host boot path, and `@dirijen/web` /
  `@dirijen/web-sdk` must not import it.
- It imports shared contracts/types from `@dirijen/web-sdk` (prompt blocks, `PromptReference`,
  UI primitives) and `@phosphor-icons/react` icons; it has no DB, network, or server routes of
  its own.
- Its components use Tailwind v4 utility classes but ship no stylesheet; the host Tailwind
  build (or an equivalent plugin build) must scan the package source to emit them.
- Plugins own surface-specific target schemas, server capture routes, uploads, and filenames.

## Tests & formal models

```bash
bun run typecheck   # strict TypeScript
bun run test        # typecheck + geometry/history/reference/schema/ports/registry/editor-state/runtime tests
```

Bounded TLA-ts models (`history`, `reference`) live under [`formal/`](./formal); see
[`formal/README.md`](./formal/README.md). For plugin authoring contracts, see
[`@dirijen/web-sdk` docs](../web-sdk/docs/00-index.md) and the
[`plugins/` directory](../../plugins/README.md).

## Styles

The package declares `"dirijenStyleSource": "src"` in its `package.json`. A plugin's CSS build scans the `dirijenStyleSource` directory of every dependency that sets it, so a plugin that depends on this package gets the toolkit's Tailwind classes in its own `dist/styles.css` with no edit to the host stylesheet.
