/**
 * Theme registration (PRD §4.2).
 */

import { createExtensionPoint } from '../../shared/extension-registry.ts';

export interface DirijenTheme {
  readonly id: string;
  readonly name: string;
  readonly className?: string;
  readonly css?: string;
}

export const themeExtensionPoint = createExtensionPoint<DirijenTheme>({
  id: 'ui.theme',
  capability: 'theme:register',
  dedupeById: true,
  sort: (a, b) => a.seq - b.seq,
});

const cssLayers = new Map<string, string>();
/** Owner token per theme id so CSS teardown only clears layers still owned by that theme. */
const themeCssOwners = new Map<string, symbol>();

export function subscribeThemeRegistry(listener: () => void): () => void {
  return themeExtensionPoint.subscribe(listener);
}

export function getThemeRegistrySnapshot(): number {
  return themeExtensionPoint.getSnapshot();
}

export function registerTheme(theme: DirijenTheme, options?: { readonly pluginId?: string }): () => void {
  const owner = Symbol(theme.id);
  themeCssOwners.set(theme.id, owner);
  const disposeCss = theme.css !== undefined ? injectCssLayer(theme.css, `theme:${theme.id}`) : undefined;
  const disposeEntry = themeExtensionPoint.contribute({
    id: theme.id,
    pluginId: options?.pluginId ?? theme.id,
    spec: theme,
  });
  return () => {
    disposeEntry();
    if (themeCssOwners.get(theme.id) === owner) {
      themeCssOwners.delete(theme.id);
      disposeCss?.();
    }
  };
}

export function getRegisteredThemes(): readonly DirijenTheme[] {
  return themeExtensionPoint.resolved().map((entry) => entry.spec);
}

export const PLUGIN_CSS_LAYER = 'dirijen-plugins';

/**
 * Split leading top-level `@import` rules from the rest of the sheet. An
 * `@import` must precede every other rule and cannot be nested inside a block,
 * so it has to move out of the `@layer` wrapper rather than be dropped.
 */
function takeLeadingImports(css: string): { readonly imports: readonly string[]; readonly body: string } {
  const imports: string[] = [];
  let cursor = 0;
  for (;;) {
    let probe = cursor;
    for (;;) {
      while (probe < css.length && /\s/.test(css.charAt(probe))) probe += 1;
      if (css.charAt(probe) === '/' && css.charAt(probe + 1) === '*') {
        const end = css.indexOf('*/', probe + 2);
        if (end === -1) return { imports, body: css.slice(cursor) };
        probe = end + 2;
        continue;
      }
      break;
    }
    if (!css.startsWith('@import', probe)) break;
    const boundary = css.charAt(probe + '@import'.length);
    if (boundary !== '' && /[\w-]/.test(boundary)) break;
    let scan = probe + '@import'.length;
    let quote = '';
    while (scan < css.length) {
      const ch = css.charAt(scan);
      if (quote !== '') {
        if (ch === '\\') scan += 2;
        else if (ch === quote) {
          quote = '';
          scan += 1;
        } else scan += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        scan += 1;
        continue;
      }
      if (ch === ';') break;
      scan += 1;
    }
    imports.push(css.slice(probe, scan + 1).trim());
    cursor = scan + 1;
    if (scan >= css.length) return { imports, body: '' };
  }
  return { imports, body: cursor === 0 ? css : css.slice(cursor) };
}

/** Re-home an `@import` into the plugin layer unless it already names a layer. */
function importIntoPluginLayer(statement: string): string {
  return /\blayer\s*\(/.test(statement)
    ? statement
    : `${statement.replace(/;\s*$/, '')} layer(${PLUGIN_CSS_LAYER});`;
}

/**
 * Wrap plugin CSS in the `dirijen-plugins` cascade layer (declared first in the
 * host's `globals.css`), so unlayered host styles always outrank it. Wrapping is
 * unconditional: the previous substring guard was defeated by a comment or a
 * string literal, and nesting inside an already-layered sheet stays layered.
 */
export function wrapPluginLayer(css: string): string {
  const { imports, body } = takeLeadingImports(css);
  const trimmed = body.trim();
  const layered = trimmed === '' ? '' : `@layer ${PLUGIN_CSS_LAYER} {\n${trimmed}\n}`;
  if (imports.length === 0) return layered;
  const hoisted = imports.map(importIntoPluginLayer).join('\n');
  return layered === '' ? hoisted : `${hoisted}\n${layered}`;
}

export function injectCssLayer(css: string, layerId = `layer-${Date.now()}`): () => void {
  const layeredCss = wrapPluginLayer(css);
  if (typeof document === 'undefined') {
    cssLayers.set(layerId, layeredCss);
    return () => {
      cssLayers.delete(layerId);
    };
  }
  const existing = document.querySelector(`style[data-dirijen-layer="${CSS.escape(layerId)}"]`);
  existing?.remove();
  const style = document.createElement('style');
  style.dataset['dirijenLayer'] = layerId;
  style.textContent = layeredCss;
  document.head.appendChild(style);
  cssLayers.set(layerId, layeredCss);
  return () => {
    style.remove();
    cssLayers.delete(layerId);
  };
}

export function getInjectedCssLayers(): ReadonlyMap<string, string> {
  return cssLayers;
}
