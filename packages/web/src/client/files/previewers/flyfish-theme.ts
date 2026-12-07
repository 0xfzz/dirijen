/**
 * Design-system stylesheet overrides injected into `@file-viewer/react`'s
 * Shadow DOM so toolbars, buttons, zoom groups, menus, and internal renderer
 * controls inherit Dirijen's CSS tokens cleanly in both light and dark themes.
 *
 * Uses strictly inherited custom properties from `globals.css` (zero hardcoded
 * color literals) so light/dark theme switches apply instantaneously without
 * recreating renderer DOM.
 */
export const FLYFISH_DESIGN_SYSTEM_CSS = `
:host,
:host([theme='dark']),
.file-viewer-web-shell,
.file-viewer-web-shell[data-viewer-theme='light'],
.file-viewer-web-shell[data-viewer-theme='dark'],
.file-viewer-web-shell[data-viewer-theme='system'] {
  --file-viewer-bg: var(--background);
  --file-viewer-content-bg: transparent;
  --file-viewer-text: var(--foreground);
  --file-viewer-muted: var(--muted-foreground);
  --file-viewer-font: 13px/1.45 var(--ui-font-sans);
  --file-viewer-border: var(--border);
  --file-viewer-toolbar-bg: var(--card);
  --file-viewer-toolbar-border: var(--border);
  --file-viewer-toolbar-shadow: var(--elev-2);
  --file-viewer-toolbar-radius: var(--radius);
  --file-viewer-toolbar-gap: 6px;
  --file-viewer-toolbar-min-height: 38px;
  --file-viewer-toolbar-padding: 4px 10px;
  --file-viewer-group-bg: var(--control);
  --file-viewer-group-border: var(--control-border);
  --file-viewer-group-gap: 2px;
  --file-viewer-group-padding: 2px;
  --file-viewer-button-color: var(--muted-foreground);
  --file-viewer-button-hover-bg: var(--button-ghost-hover);
  --file-viewer-button-hover-color: var(--foreground);
  --file-viewer-button-disabled-color: var(--subtle-foreground);
  --file-viewer-button-radius: calc(var(--radius) - 2px);
  --file-viewer-button-min-width: 28px;
  --file-viewer-button-height: 24px;
  --file-viewer-button-padding: 0 8px;
  --file-viewer-icon-button-size: 24px;
  --file-viewer-zoom-meter-min-width: 44px;
  --file-viewer-zoom-meter-padding: 0 6px;
  --file-viewer-search-input-height: 26px;
  --file-viewer-search-button-min-width: 26px;
  --file-viewer-search-count-min-width: 38px;
  --file-viewer-input-bg: var(--control);
  --file-viewer-input-color: var(--foreground);
  --file-viewer-focus-ring: var(--ring);
  --file-viewer-panel: var(--card);
}

@media (prefers-color-scheme: dark) {
  .file-viewer-web-shell[data-viewer-theme='system'] {
    --file-viewer-bg: var(--background);
    --file-viewer-content-bg: transparent;
    --file-viewer-text: var(--foreground);
    --file-viewer-muted: var(--muted-foreground);
    --file-viewer-border: var(--border);
    --file-viewer-toolbar-bg: var(--card);
    --file-viewer-toolbar-border: var(--border);
    --file-viewer-group-bg: var(--control);
    --file-viewer-group-border: var(--control-border);
    --file-viewer-button-color: var(--muted-foreground);
    --file-viewer-button-hover-bg: var(--button-ghost-hover);
    --file-viewer-button-hover-color: var(--foreground);
    --file-viewer-button-disabled-color: var(--subtle-foreground);
    --file-viewer-input-bg: var(--control);
    --file-viewer-input-color: var(--foreground);
  }
}

.file-viewer-web-shell {
  font-family: var(--ui-font-sans);
  color: var(--foreground);
}

.file-viewer-web-toolbar {
  background: color-mix(in oklab, var(--muted) 30%, var(--background));
  border-bottom: 1px solid var(--border);
  box-shadow: none;
}

.file-viewer-web-toolbar-group {
  border-radius: var(--radius);
  background: var(--control);
  border: 1px solid var(--control-border);
}

.file-viewer-web-toolbar button,
.file-viewer-web-print-menu > button {
  font-family: var(--ui-font-sans);
  font-size: 12px;
  font-weight: 500;
  color: var(--muted-foreground);
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.file-viewer-web-toolbar > button,
.file-viewer-web-print-menu > button {
  border: 1px solid var(--control-border);
  background: var(--control);
  color: var(--foreground);
  border-radius: var(--radius);
  padding: 0 10px;
  height: 28px;
}

.file-viewer-web-toolbar > button:hover:not(:disabled),
.file-viewer-web-print-menu > button:hover:not(:disabled) {
  background: var(--control-hover);
  border-color: var(--control-border-hover);
  color: var(--foreground);
}

.file-viewer-web-toolbar button:disabled,
.file-viewer-web-print-menu > button:disabled {
  opacity: 0.45;
}

.file-viewer-web-toolbar .file-viewer-web-zoom-meter,
.file-viewer-web-toolbar .file-viewer-web-zoom-meter--readonly,
.file-viewer-web-search-count {
  font-family: var(--ui-font-mono);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--muted-foreground);
}

.file-viewer-web-search input {
  border: 1px solid var(--control-border);
  border-radius: calc(var(--radius) - 2px);
  background: var(--control);
  color: var(--foreground);
  font-family: var(--ui-font-sans);
}

.file-viewer-web-search input:focus {
  outline: none;
  border-color: var(--ring);
  box-shadow: 0 0 0 1px var(--ring);
}

.file-viewer-web-print-menu-panel {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: var(--elev-2);
}

/* Image viewer: match tokens, remove modal lightbox overlay, enable clean pan cursor */
.file-viewer-web-shell .image-viewer {
  background: transparent;
  color: var(--foreground);
}

.file-viewer-web-shell .image-toolbar {
  top: 10px;
  margin: 10px 10px -42px auto;
  height: 32px;
  padding: 2px 4px;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--popover);
  box-shadow: var(--elev-2);
  backdrop-filter: blur(8px);
}

.file-viewer-web-shell .image-toolbar button {
  width: 26px;
  height: 26px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--muted-foreground);
  font-family: var(--ui-font-sans);
  font-size: 15px;
  font-weight: 500;
}

.file-viewer-web-shell .image-toolbar button:hover:not(:disabled) {
  border-color: transparent;
  background: var(--button-ghost-hover);
  color: var(--foreground);
}

.file-viewer-web-shell .image-toolbar button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.file-viewer-web-shell .image-rotation-meter {
  min-width: 34px;
  color: var(--muted-foreground);
  font-family: var(--ui-font-mono);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.file-viewer-web-shell .image-stage img {
  cursor: default;
  background: transparent;
  box-shadow: var(--elev-2);
}

.file-viewer-web-shell [data-viewer-image-hand-tool='true'] img {
  cursor: grab;
}

.file-viewer-web-shell [data-viewer-image-panning='true'] img {
  cursor: grabbing;
}

.file-viewer-web-shell .image-lightbox,
.image-lightbox {
  display: none !important;
  pointer-events: none !important;
}

/* PDF / Archive / CAD / 3D / Drawing / EPUB / Typst / OFD / Text sub-toolbars */
.file-viewer-web-shell :is(
  .pdf-shell,
  .pdf-wrapper,
  .cad-shell,
  .cad-body,
  .model-viewer,
  .ofd-viewer,
  .typst-viewer,
  .drawing-viewer,
  .epub-viewer,
  .archive-viewer
) {
  background: transparent;
  color: var(--foreground);
  font-family: var(--ui-font-sans);
}

.file-viewer-web-shell :is(
  .pdf-toolbar,
  .cad-toolbar,
  .model-toolbar,
  .ofd-toolbar,
  .drawing-toolbar,
  .epub-toolbar,
  .typst-toolbar,
  .archive-preview-toolbar,
  .xml-profile-controls,
  .html-viewer-toolbar
) {
  background: color-mix(in oklab, var(--muted) 30%, var(--background));
  color: var(--foreground);
  border-color: var(--border);
  box-shadow: none;
}

.file-viewer-web-shell .pdf-toolbar {
  min-height: 40px;
  padding: 4px 10px;
  gap: 6px;
}

.file-viewer-web-shell :is(.pdf-toolbar-group, .ofd-toolbar-group) {
  height: 30px;
  padding: 2px;
  gap: 2px;
  border-color: var(--control-border);
  border-radius: var(--radius);
  background: var(--control);
  box-shadow: none;
}

.file-viewer-web-shell :is(
  .pdf-icon-button,
  .pdf-scale-button,
  .pdf-nav-tabs button,
  .pdf-outline-button,
  .ofd-page-button,
  .cad-tools button,
  .cad-layers button,
  .model-actions button,
  .drawing-toolbar button,
  .epub-toolbar button
) {
  height: 24px;
  color: var(--muted-foreground);
  background: transparent;
  border-color: transparent;
  border-radius: calc(var(--radius) - 2px);
  font-family: var(--ui-font-sans);
  font-weight: 500;
}

.file-viewer-web-shell :is(
  .pdf-icon-button,
  .pdf-scale-button,
  .pdf-nav-tabs button,
  .pdf-outline-button,
  .ofd-page-button,
  .cad-tools button,
  .cad-layers button,
  .model-actions button,
  .drawing-toolbar button,
  .epub-toolbar button
):hover:not(:disabled) {
  background: var(--button-ghost-hover);
  color: var(--foreground);
  border-color: transparent;
}

.file-viewer-web-shell :is(
  .pdf-icon-button--active,
  .pdf-nav-tabs button.active,
  .model-actions button.active,
  .cad-tools button.active
) {
  background: var(--ui-accent);
  color: var(--foreground);
  border-color: var(--border);
}

.file-viewer-web-shell :is(.archive-preview-toolbar button, .archive-preview-toolbar .archive-sidebar-toggle) {
  background: var(--control);
  color: var(--foreground);
  border: 1px solid var(--control-border);
  border-radius: calc(var(--radius) - 2px);
  font-family: var(--ui-font-sans);
  font-weight: 500;
}

.file-viewer-web-shell :is(.archive-preview-toolbar button, .archive-preview-toolbar .archive-sidebar-toggle):hover:not(:disabled) {
  background: var(--control-hover);
  border-color: var(--control-border-hover);
}

.file-viewer-web-shell :is(
  .pdf-nav-pane,
  .pdf-nav-head,
  .pdf-nav-tabs,
  .pdf-outline-empty,
  .pdf-state,
  .cad-layers,
  .cad-inspector,
  .cad-layers-head,
  .epub-toc,
  .epub-state,
  .archive-sidebar
) {
  background: var(--card);
  color: var(--foreground);
  border-color: var(--border);
}

.file-viewer-web-shell .pdf-page-button {
  background: var(--control);
  color: var(--foreground);
  border-color: var(--border);
}

.file-viewer-web-shell .pdf-page-button:hover {
  background: var(--control-hover);
  border-color: var(--control-border-hover);
}

.file-viewer-web-shell .pdf-page-button--active {
  background: var(--ui-accent);
  border-color: var(--border);
  box-shadow: inset 2px 0 0 var(--foreground);
}

.file-viewer-web-shell .pdf-page-thumb {
  background: var(--card);
  color: var(--foreground);
  border-color: var(--border);
}

.file-viewer-web-shell :is(
  .pdf-page-meter,
  .pdf-rotation-meter,
  .pdf-nav-head,
  .typst-toolbar span,
  .typst-toolbar em,
  .archive-head span,
  .archive-preview-toolbar span,
  .cad-zoom,
  .cad-meta span,
  .cad-inspector dt
) {
  color: var(--muted-foreground);
}

.file-viewer-web-shell :is(
  .pdf-page-meter strong,
  .pdf-nav-head strong,
  .typst-toolbar strong,
  .archive-head strong,
  .archive-preview-toolbar strong,
  .cad-layers-head strong,
  .cad-inspector strong,
  .cad-inspector dd
) {
  color: var(--foreground);
}

.file-viewer-web-shell .pdf-state--error {
  color: var(--destructive);
  background: var(--destructive-soft);
  border-color: var(--destructive-border);
}
`;

const THEME_STYLE_ATTR = 'data-dirijen-flyfish-theme';
const cachedSheetsByDocument = new WeakMap<Document, CSSStyleSheet>();

function getConstructableSheet(doc: Document): CSSStyleSheet | null {
  const cached = cachedSheetsByDocument.get(doc);
  if (cached !== undefined) return cached;
  const win = doc.defaultView;
  const Ctor = win?.CSSStyleSheet;
  if (typeof Ctor !== 'function') return null;
  try {
    const sheet = new Ctor();
    if (typeof sheet.replaceSync !== 'function') return null;
    sheet.replaceSync(FLYFISH_DESIGN_SYSTEM_CSS);
    cachedSheetsByDocument.set(doc, sheet);
    return sheet;
  } catch {
    return null;
  }
}

function applyThemeToShadowRoot(shadowRoot: ShadowRoot): void {
  const doc = shadowRoot.ownerDocument;
  const sheet = getConstructableSheet(doc);
  if (sheet !== null && 'adoptedStyleSheets' in shadowRoot && Array.isArray(shadowRoot.adoptedStyleSheets)) {
    const existingIndex = shadowRoot.adoptedStyleSheets.indexOf(sheet);
    if (existingIndex === -1 || existingIndex !== shadowRoot.adoptedStyleSheets.length - 1) {
      const rest = shadowRoot.adoptedStyleSheets.filter((s) => s !== sheet);
      shadowRoot.adoptedStyleSheets = [...rest, sheet];
    }
    return;
  }

  let styleEl = shadowRoot.querySelector(`style[${THEME_STYLE_ATTR}="true"]`);
  if (styleEl === null) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(THEME_STYLE_ATTR, 'true');
    styleEl.textContent = FLYFISH_DESIGN_SYSTEM_CSS;
    shadowRoot.append(styleEl);
  } else if (shadowRoot.lastElementChild !== styleEl) {
    shadowRoot.append(styleEl);
  }
}

/**
 * Recursively walks `root` and any nested open `ShadowRoot`s and attaches the
 * Dirijen design-system stylesheet as the last adopted stylesheet so all
 * `@file-viewer` controls inherit host theme tokens.
 */
export function applyFlyfishThemeToHost(root: Element | null): void {
  if (root === null) return;
  const visited = new Set<Element | ShadowRoot>();

  const visit = (node: Element | ShadowRoot): void => {
    if (visited.has(node)) return;
    visited.add(node);

    if (node instanceof ShadowRoot) {
      applyThemeToShadowRoot(node);
    } else if (node.shadowRoot !== null) {
      visit(node.shadowRoot);
    }

    for (const child of node.querySelectorAll('*')) {
      if (child.shadowRoot !== null) {
        visit(child.shadowRoot);
      }
    }
  };

  visit(root);
}
