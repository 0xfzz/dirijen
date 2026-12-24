/**
 * Pure build/CSS/metafile policy for the plugin bundler.
 *
 * The bundler module owns Node/Bun bindings (filesystem, `Bun.build`, child
 * processes); these decisions are pure so they can be tested and modeled
 * without those bindings.
 */
import { isRecord } from '../shared/primitives.ts';

export const DEFAULT_BROWSER_SDK_SPECIFIERS = [
  '@dirijen/web-sdk',
  '@dirijen/web-sdk/contracts',
  '@dirijen/web-sdk/display',
  '@dirijen/web-sdk/ui',
  '@dirijen/web-sdk/ui/utils',
  '@dirijen/web-sdk/ui/format',
  '@dirijen/web-sdk/client',
  '@dirijen/web-sdk/client/hooks',
  '@dirijen/web-sdk/client/runtime/responsive',
  '@dirijen/web-sdk/client/plugins/react',
  '@dirijen/web-sdk/plugins',
] as const;

const SERVER_OR_NON_RUNTIME_SUBPATHS = new Set(['./server', './dev']);

/** Derive the browser-external SDK subpaths from a parsed package.json value. */
export function deriveBrowserSdkSpecifiersFromPackage(raw: unknown): string[] {
  const exportsField = isRecord(raw) ? raw['exports'] : undefined;
  const exportsMap = isRecord(exportsField) ? exportsField : {};
  const out: string[] = [];
  for (const key of Object.keys(exportsMap)) {
    if (SERVER_OR_NON_RUNTIME_SUBPATHS.has(key)) continue;
    if (key.includes('*') || key.endsWith('.css')) continue;
    out.push(key === '.' ? '@dirijen/web-sdk' : `@dirijen/web-sdk/${key.slice(2)}`);
  }
  return out;
}

export function isBrowserHostSpecifier(specifier: string, shimmedSpecifiers: ReadonlySet<string>): boolean {
  return shimmedSpecifiers.has(specifier) || specifier.startsWith('@dirijen/web-sdk/client/hooks/');
}

export interface RawMetafileLike {
  readonly outputs?: Record<
    string,
    {
      readonly bytes?: number;
      readonly inputs?: Record<string, { readonly bytesInOutput?: number }>;
    }
  >;
}

export interface BundleMetafileSummaryLike {
  readonly outputs: readonly {
    readonly path: string;
    readonly bytes: number;
    readonly topInputs: readonly { readonly path: string; readonly bytesInOutput: number }[];
  }[];
}

function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

export function summarizeMetafile(
  metafile: RawMetafileLike | undefined,
  stripPrefixValue: string,
): BundleMetafileSummaryLike {
  const outputs = Object.entries(metafile?.outputs ?? {}).map(([path, output]) => ({
    path: stripPrefix(path, stripPrefixValue),
    bytes: output.bytes ?? 0,
    topInputs: Object.entries(output.inputs ?? {})
      .map(([inputPath, input]) => ({
        path: stripPrefix(inputPath, stripPrefixValue),
        bytesInOutput: input.bytesInOutput ?? 0,
      }))
      .sort((a, b) => b.bytesInOutput - a.bytesInOutput)
      .slice(0, 10),
  }));
  outputs.sort((a, b) => b.bytes - a.bytes);
  return { outputs };
}

/** Split leading top-level `@import` lines from the rest of a stylesheet. */
export function splitTopLevelCssImports(css: string): {
  readonly imports: readonly string[];
  readonly body: string;
} {
  const imports: string[] = [];
  const rest: string[] = [];
  let inLeading = true;
  for (const line of css.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (inLeading && trimmed === '') continue;
    if (inLeading && /^@import\b/.test(trimmed)) {
      imports.push(trimmed);
      continue;
    }
    inLeading = false;
    rest.push(line);
  }
  return { imports, body: rest.join('\n').trim() };
}

export function stripTailwindCommentHeader(css: string): string {
  return css.replace(/\/\*![\s\S]*?\*\/\s*/g, '').trim();
}

export function hasMaterialTailwindUtilities(css: string): boolean {
  const stripped = css
    .replace(/@layer properties\{[\s\S]*?\}\s*/g, '')
    .replace(/@property\s+--[\w-]+\{[^}]*\}\s*/g, '')
    .trim();
  return stripped.length > 0;
}

export interface PluginBuildOutcomeInput {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly error?: string | undefined;
}

export type PluginBuildOutcome =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly error: string };

/** Decide the CLI log/error line for a completed build result. */
export function pluginBuildOutcome(result: PluginBuildOutcomeInput, label: string): PluginBuildOutcome {
  if (!result.ok) {
    return { ok: false, error: result.error ?? `Failed to build ${label}` };
  }
  return { ok: true, message: `built ${label}: ${result.files.join(', ')}` };
}
