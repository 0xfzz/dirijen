/**
 * Pure build/CSS/metafile policy for the plugin bundler.
 *
 * The bundler module owns Node/Bun bindings (filesystem, `Bun.build`, child
 * processes); these decisions are pure so they can be tested and modeled
 * without those bindings.
 */
import { isRecord } from '../shared/primitives.ts';

/** Global installed by the host page that resolves shared browser modules. */
export const HOST_MODULE_GLOBAL = '__DIRIJEN_HOST__';

/** Package whose `exports` map is the single source for browser SDK host modules. */
export const WEB_SDK_PACKAGE_NAME = '@dirijen/web-sdk';

/** A relative request alias that resolves to a host module specifier. */
export interface HostModuleAliasRule {
  /** Substring matched against the normalized importer path (e.g. a package name). */
  readonly importerIncludes: string;
  /** Regular-expression source matched against the requested specifier. */
  readonly requestPattern: string;
}

/** One module provided by the host page or externalized from plugin builds. */
export interface HostModuleSpec {
  /** Exact module specifier, or trailing `/*` wildcard for export subpaths. */
  readonly specifier: string;
  /** Keep exact specifiers external in plugin bundles. */
  readonly external: boolean;
  /** Rewrite browser imports to the host module shim. */
  readonly browserShim: boolean;
  /** Optional relative imports that alias onto this host module. */
  readonly aliases?: readonly HostModuleAliasRule[];
}

/** Declarative policy for deriving host modules from `@dirijen/web-sdk` exports. */
export interface HostModulePolicy {
  readonly sdkPackageName: string;
  /** SDK export subpaths never shimmed in browsers (`./server`, `./dev`). */
  readonly nonBrowserExportSubpaths: readonly string[];
  /** SDK export subpaths externalized for Bun builds but never browser-shimmed. */
  readonly serverExternalExportSubpaths: readonly string[];
  /** Non-SDK host modules shared with browser and server builds. */
  readonly hostModules: readonly HostModuleSpec[];
}

export const HOST_MODULE_POLICY: HostModulePolicy = {
  sdkPackageName: WEB_SDK_PACKAGE_NAME,
  nonBrowserExportSubpaths: ['./server', './dev'],
  serverExternalExportSubpaths: ['./server'],
  hostModules: [
    { specifier: 'react', external: true, browserShim: true },
    { specifier: 'react-dom', external: true, browserShim: true },
    { specifier: 'react-dom/client', external: true, browserShim: true },
    { specifier: 'react/jsx-runtime', external: true, browserShim: true },
    { specifier: 'react/jsx-dev-runtime', external: true, browserShim: true },
    {
      specifier: '@phosphor-icons/react/lib/context',
      external: true,
      browserShim: true,
      aliases: [
        {
          importerIncludes: '@phosphor-icons/react',
          requestPattern: String.raw`^\./context(?:\.es)?\.js$`,
        },
      ],
    },
  ],
};

/** Resolved host-module configuration shared by externals, shim regex, and aliases. */
export interface HostModuleConfig {
  readonly sdkPackageName: string;
  readonly specs: readonly HostModuleSpec[];
  /** Browser-safe SDK exports (excluding server/dev/css/wildcards per policy). */
  readonly sdkBrowserSpecifiers: readonly string[];
  /** Wildcard browser SDK specifiers derived from exports (e.g. `.../client/hooks/*`). */
  readonly sdkBrowserPatterns: readonly string[];
  /** SDK exports externalized for Bun builds only (e.g. `.../server`). */
  readonly sdkServerSpecifiers: readonly string[];
  /** Exact specifiers kept external in plugin builds. */
  readonly externalSpecifiers: readonly string[];
  /** Exact specifiers rewritten to the host module shim in browser bundles. */
  readonly browserShimSpecifiers: readonly string[];
  /** Wildcard specifiers rewritten to the host module shim in browser bundles. */
  readonly browserShimPatterns: readonly string[];
}

function sdkSpecifierForExportKey(packageName: string, exportKey: string): string {
  return exportKey === '.' ? packageName : `${packageName}/${exportKey.slice(2)}`;
}

function isExcludedWildcardExport(key: string, policy: HostModulePolicy): boolean {
  return policy.nonBrowserExportSubpaths.some((subpath) => key.startsWith(`${subpath}/`));
}

/** Derive host-module config from a parsed `@dirijen/web-sdk/package.json` value. */
export function deriveHostModuleConfigFromPackage(
  raw: unknown,
  policy: HostModulePolicy = HOST_MODULE_POLICY,
): HostModuleConfig {
  const exportsField = isRecord(raw) ? raw['exports'] : undefined;
  const exportsMap = isRecord(exportsField) ? exportsField : {};
  const sdkBrowserSpecifiers: string[] = [];
  const sdkBrowserPatterns: string[] = [];
  const sdkServerSpecifiers: string[] = [];
  const derivedSpecs: HostModuleSpec[] = [];

  for (const key of Object.keys(exportsMap)) {
    if (key.includes('*')) {
      if (!key.endsWith('/*') || key.endsWith('.css') || isExcludedWildcardExport(key, policy)) continue;
      const pattern = sdkSpecifierForExportKey(policy.sdkPackageName, key);
      sdkBrowserPatterns.push(pattern);
      derivedSpecs.push({ specifier: pattern, external: false, browserShim: true });
      continue;
    }
    if (key.endsWith('.css')) continue;
    const specifier = sdkSpecifierForExportKey(policy.sdkPackageName, key);
    if (policy.nonBrowserExportSubpaths.includes(key)) {
      if (policy.serverExternalExportSubpaths.includes(key)) {
        sdkServerSpecifiers.push(specifier);
        derivedSpecs.push({ specifier, external: true, browserShim: false });
      }
      continue;
    }
    sdkBrowserSpecifiers.push(specifier);
    derivedSpecs.push({ specifier, external: true, browserShim: true });
  }

  const specs = [...policy.hostModules, ...derivedSpecs];
  const externalSpecifiers: string[] = [];
  const browserShimSpecifiers: string[] = [];
  const browserShimPatterns: string[] = [];
  for (const spec of specs) {
    if (spec.specifier.includes('*')) {
      if (spec.browserShim) browserShimPatterns.push(spec.specifier);
      continue;
    }
    if (spec.external) externalSpecifiers.push(spec.specifier);
    if (spec.browserShim) browserShimSpecifiers.push(spec.specifier);
  }

  return {
    sdkPackageName: policy.sdkPackageName,
    specs,
    sdkBrowserSpecifiers,
    sdkBrowserPatterns,
    sdkServerSpecifiers,
    externalSpecifiers,
    browserShimSpecifiers,
    browserShimPatterns,
  };
}

/** Browser SDK specifiers declared explicitly by package exports (no css/wildcards). */
export function deriveBrowserSdkSpecifiersFromPackage(
  raw: unknown,
  policy: HostModulePolicy = HOST_MODULE_POLICY,
): string[] {
  return [...deriveHostModuleConfigFromPackage(raw, policy).sdkBrowserSpecifiers];
}

function matchesHostPattern(specifier: string, pattern: string): boolean {
  return pattern.endsWith('/*') ? specifier.startsWith(pattern.slice(0, -1)) : specifier === pattern;
}

export function isBrowserHostSpecifier(specifier: string, config: HostModuleConfig): boolean {
  return (
    config.browserShimSpecifiers.includes(specifier) ||
    config.browserShimPatterns.some((pattern) => matchesHostPattern(specifier, pattern))
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Generate the bundler `onResolve` filter matching every configured browser host module. */
export function hostModuleShimFilterSource(config: HostModuleConfig): string {
  const alternatives = [
    ...config.browserShimSpecifiers.map(escapeRegExp),
    ...config.browserShimPatterns.map((pattern) =>
      pattern.endsWith('/*') ? `${escapeRegExp(pattern.slice(0, -1))}.*` : escapeRegExp(pattern),
    ),
  ];
  return `^(?:${alternatives.join('|')})$`;
}

export interface ResolvedHostModuleAliasRule extends HostModuleAliasRule {
  readonly specifier: string;
}

/** Flatten configured alias rules into `(requestPattern, importerIncludes) -> specifier` entries. */
export function hostModuleAliasRules(config: HostModuleConfig): readonly ResolvedHostModuleAliasRule[] {
  return config.specs.flatMap((spec) =>
    (spec.aliases ?? []).map((alias) => ({ ...alias, specifier: spec.specifier })),
  );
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
