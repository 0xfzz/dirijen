/**
 * DIRECT + MODELED — exercises
 * `packages/web/src/server/harnesses/installer.ts` (`classifyInstallSource`
 * and `packageRootOf`) directly with fake FileSystem stat ports and an injected
 * module-resolver port: explicit/auto path vs package classification plus
 * resolver-driven package entry -> nearest `package.json` upward walk with no
 * fixed depth cap or synthetic anchor file.
 *
 * MODELED — mirrors the remaining harness discovery/install-source/assets
 * rules: `packages/web/src/server/harnesses/discovery.ts` (`toAdapterId`,
 * `versionOf`, `resolvePackageEntry`, `readAdapterManifest`,
 * `describeHarnessPath`, `discoverInSource` order/filter, `defaultHarnessSources`
 * precedence, `discoverHarnesses` rank dedupe/sort and builtin root selection
 * from explicit/package-relative resources, `resolveHarnessIcon` containment,
 * `isModuleFile`/wrapper manifest rules), and
 * `packages/web/src/server/harnesses/assets.ts` (`computeIconUrls` URL/rev
 * derivation, `readContainedIcon` extension/subpath/realpath containment/size
 * bound/etag, MAX_ICON_BYTES). `discovery.ts`/`assets.ts` import
 * `@dirijen/platform` (`node:readline`), so they remain modeled.
 *
 * State: `lastCase` selects one of 27 discovery/install/asset scenarios;
 * `caseHolds` records the evaluated result; clock pinned to 0 (missing pkg
 * version/entry fixtures are literals).
 * Bounds: ids `@scope/dirijen-adapter-Foo`, `adapter-bar`, `Foo_Bar!`, `''`;
 * source types cli/workspace/user/npm/builtin with ranks 0/1/2/2/4; roots
 * `/cwd`, `/home`, `/root`, `/root/escaped`; icon paths `assets/light.svg`,
 * `.png`, `logo.bmp`, `../x.svg`, `dir\x.svg`; mtime 77, sizes
 * 512*1024/512*1024+1; package.json/exports/main/DEFAULT_ENTRIES candidates;
 * manifest valid/invalid/absent/parse fail/wrapper `{manifest}`; ENOENT vs
 * other read errors; stat existing/missing; explicit kind path/package/absent;
 * NUL/blank sources.
 * Properties: `toAdapterId` lowercases, strips scope/`dirijen-adapter-`/
 * `adapter-` prefixes, collapses non-alphanumerics to dashes, trims dashes and
 * falls back to `adapter`; version picks manifest version, then nonblank
 * package version, else `0.0.0`; entry resolution tries exports string,
 * exports['.'] string or import/default/bun object, main, then documented
 * DEFAULT_ENTRIES in order and returns the first existing file; manifests take
 * `dirijen.adapter.json` (accepting a `{manifest}` wrapper) over
 * `package.json#dirijenAdapter`, then an adapter-shaped `package.json#dirijen`,
 * validate schema, and report read/parse/schema diagnostics with ENOENT package
 * reads ignored; describeHarnessPath returns
 * module file candidates with basename-derived id/root directory, directory
 * candidates with manifest/pkg-name/path id precedence, emits EntryMissing
 * only when a manifest exists but no entry resolves, and returns null for
 * missing/non-module/missing-entry paths; discovery takes a direct candidate
 * first, then non-dot/non-node_modules children; default sources emit CLI
 * specs then CLI dirs (resolved relative to cwd), workspace `adapters` and
 * the legacy `.ansambel/adapters` alias (shared constant), then user
 * `home/.dirijen/adapters` in that order; discoverHarnesses keeps lower
 * ADAPTER_SOURCE_RANK (cli 0, workspace 1, user/npm 2, builtin 4) on duplicate
 * id, skips builtins when noDefaultAdapters, resolves builtin roots from
 * explicit injected dirs or package-relative resources (no monorepo ancestor
 * scan), keeps only packages declaring an adapter manifest and not opting out
 * via `dirijenExample`, and sorts by rank then id; resolveHarnessIcon requires
 * a declared light/dark icon resolving inside the harness root; installer
 * classify rejects blank/NUL, honors explicit kind=package without stat,
 * explicit kind=path requiring an existing stat, and auto-detects existing
 * path else package specifier; packageRootOf returns null when the injected
 * resolver cannot resolve the entry, otherwise walks up from the entry
 * directory through injected fs stats (no fixed depth cap) for the nearest
 * package.json; computeIconUrls requires both icon files inside root and
 * emits `/api/adapters/<encoded-id>/assets/<rel>?rev=<trunc mtime>`; icon
 * reads reject missing discovery, unsafe subpaths, disallowed extensions
 * (only svg/png/webp/jpg/jpeg), realpath escapes, failed/oversized bounded
 * reads (>512KiB), and return `etag="trunc(mtime)-size"` with derived MIME.
 * Exclusions: real filesystem stat/readdir/realpath/readFile, actual JSON
 * read/parse/stat fixtures, Node/Bun module resolution internals (injected
 * resolver is faked), URL encodeURIComponent implementation details
 * beyond ids without reserved chars, error formatting
 * (`server-harness-errors.tla.ts`).
 */
import { classifyInstallSource, packageRootOf } from '../src/server/harnesses/installer.ts';

type CaseId =
  | 'adapter_id_slug'
  | 'version_precedence'
  | 'package_entry_export_string'
  | 'package_entry_export_dot_record'
  | 'package_entry_main_and_default_order'
  | 'manifest_adapter_file_valid_and_wrapper'
  | 'manifest_package_declared_valid'
  | 'manifest_schema_invalid_diagnostic'
  | 'manifest_read_errors_and_enoent'
  | 'describe_module_file'
  | 'describe_directory_manifest_id'
  | 'describe_directory_pkg_name_then_path'
  | 'describe_missing_entry_with_manifest'
  | 'describe_non_module_or_missing_null'
  | 'discover_source_direct_and_children'
  | 'default_sources_order'
  | 'discover_rank_dedupe_and_sort'
  | 'discover_skips_builtin_when_disabled'
  | 'builtin_candidates_manifest_and_example_optout'
  | 'builtin_roots_from_injected_and_resource_options'
  | 'resolve_icon_containment'
  | 'classify_install_source'
  | 'classify_install_explicit_kind'
  | 'package_root_of_walk'
  | 'compute_icon_urls'
  | 'read_contained_icon_filters'
  | 'read_contained_icon_containment_and_size'
  | 'read_contained_icon_etag';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const RANK: Record<string, number> = { cli: 0, workspace: 1, user: 2, npm: 2, plugin: 3, builtin: 4 };
const MAX_ICON_BYTES = 512 * 1024;
const ALLOWED_ICON_EXTS = new Set(['.svg', '.png', '.webp', '.jpg', '.jpeg']);
const MODULE_EXTS = new Set(['.ts', '.mts', '.mjs', '.js', '.cjs', '.tsx']);
const DEFAULT_ENTRIES = [
  'src/index.ts',
  'src/index.mjs',
  'src/index.js',
  'index.ts',
  'index.mjs',
  'index.js',
];

const toAdapterId = (raw: string): string => {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/^dirijen-adapter-/, '')
    .replace(/^adapter-/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'adapter' : slug;
};

const versionOf = (pkg: Record<string, unknown> | null, manifest: { version?: string } | null): string => {
  if (manifest?.version !== undefined) return manifest.version;
  const declared = pkg?.['version'];
  return typeof declared === 'string' && declared.trim() !== '' ? declared : '0.0.0';
};

const extOf = (path: string): string => {
  const leaf = path.split('/').pop() ?? path;
  const idx = leaf.lastIndexOf('.');
  return idx <= 0 ? '' : leaf.slice(idx).toLowerCase();
};

const basenameNoExt = (path: string): string => {
  const leaf = path.split('/').pop() ?? path;
  const ext = extOf(leaf);
  return ext === '' ? leaf : leaf.slice(0, leaf.length - ext.length);
};

const basename = (path: string): string =>
  path
    .split('/')
    .filter((p) => p !== '')
    .pop() ?? '';

const resolveContained = (base: string, rel: string): string => {
  const stack = rel.startsWith('/') ? [] : base.split('/').filter((p) => p !== '');
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return `/${stack.join('/')}`;
};

const inside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(`${root}/`);

const resolvePackageEntryModel = (
  pkg: Record<string, unknown> | null,
  existing: readonly string[],
): string | null => {
  const exported = pkg?.['exports'];
  const candidates: string[] = [];
  if (typeof exported === 'string') candidates.push(exported);
  if (typeof exported === 'object' && exported !== null) {
    const dot = (exported as Record<string, unknown>)['.'];
    if (typeof dot === 'string') candidates.push(dot);
    else if (typeof dot === 'object' && dot !== null) {
      for (const key of ['import', 'default', 'bun']) {
        const value = (dot as Record<string, unknown>)[key];
        if (typeof value === 'string') candidates.push(value);
      }
    }
  }
  const main = pkg?.['main'];
  if (typeof main === 'string') candidates.push(main);
  candidates.push(...DEFAULT_ENTRIES);
  for (const candidate of candidates) {
    const value = resolveContained('/', candidate);
    if (existing.includes(value)) return value;
  }
  return null;
};

const isModuleFile = (path: string): boolean => MODULE_EXTS.has(extOf(path));

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'adapter_id_slug') {
    return (
      toAdapterId('  @scope/dirijen-adapter-Foo_Bar!  ') === 'foo-bar' &&
      toAdapterId('adapter-baz') === 'baz' &&
      toAdapterId('dirijen-adapter-claude-code') === 'claude-code' &&
      toAdapterId('!!!') === 'adapter' &&
      toAdapterId('My Adapter') === 'my-adapter'
    );
  }
  if (id === 'version_precedence') {
    return (
      versionOf(null, { version: '1.2.3' }) === '1.2.3' &&
      versionOf({ version: '9.9.9' }, null) === '9.9.9' &&
      versionOf({ version: '   ' }, null) === '0.0.0' &&
      versionOf({}, null) === '0.0.0' &&
      versionOf({ version: '1.0.0' }, {}) === '1.0.0'
    );
  }
  if (id === 'package_entry_export_string') {
    return resolvePackageEntryModel({ exports: './dist/a.js' }, ['/dist/a.js']) === '/dist/a.js';
  }
  if (id === 'package_entry_export_dot_record') {
    const pkg = { exports: { '.': { bun: './bun.js', import: './esm.js', default: './cjs.js' } } };
    return (
      resolvePackageEntryModel(pkg, ['/esm.js', '/cjs.js']) === '/esm.js' &&
      resolvePackageEntryModel(pkg, ['/cjs.js']) === '/cjs.js'
    );
  }
  if (id === 'package_entry_main_and_default_order') {
    const pkg = { main: './main.js' };
    return (
      resolvePackageEntryModel(pkg, ['/src/index.ts', '/main.js']) === '/main.js' &&
      resolvePackageEntryModel(null, ['/index.js', '/src/index.ts']) === '/src/index.ts' &&
      resolvePackageEntryModel(null, ['/src/index.ts']) === '/src/index.ts' &&
      resolvePackageEntryModel(null, ['/none']) === null
    );
  }
  if (id === 'manifest_adapter_file_valid_and_wrapper') {
    const resolveManifest = (parsed: unknown, schemaValid: boolean): { ok: boolean; id?: string } => {
      const candidate =
        typeof parsed === 'object' &&
        parsed !== null &&
        'manifest' in parsed &&
        typeof (parsed as { manifest: unknown }).manifest === 'object'
          ? (parsed as { manifest: { id: string } }).manifest
          : (parsed as { id: string });
      return schemaValid ? { ok: true, id: candidate.id } : { ok: false };
    };
    return (
      resolveManifest({ id: 'direct' }, true).id === 'direct' &&
      resolveManifest({ manifest: { id: 'wrapped' } }, true).id === 'wrapped' &&
      !resolveManifest({ id: 'x' }, false).ok
    );
  }
  if (id === 'manifest_package_declared_valid') {
    const readPkgManifest = (pkg: Record<string, unknown>): { id: string; entry: string } | null => {
      for (const key of ['dirijenAdapter', 'dirijen']) {
        const candidate = pkg[key];
        if (typeof candidate !== 'object' || candidate === null) continue;
        const record = candidate as { id?: unknown; entry?: unknown; contractVersion?: unknown };
        const adapterish = key === 'dirijenAdapter' || 'contractVersion' in record || 'entry' in record;
        if (!adapterish) continue;
        if (typeof record.id === 'string' && typeof record.entry === 'string') {
          return { id: record.id, entry: record.entry };
        }
      }
      return null;
    };
    const legacy = readPkgManifest({
      version: '2.0.0',
      dirijenAdapter: { id: 'pkg-adapter', entry: 'src/index.ts' },
    });
    const shared = readPkgManifest({
      dirijen: { id: 'shared-adapter', entry: 'src/index.ts', contractVersion: 2 },
    });
    const pluginOnly = readPkgManifest({
      dirijen: { id: 'plugin', displayName: 'Plugin', apiVersion: '*' },
    });
    return (
      legacy?.id === 'pkg-adapter' &&
      legacy.entry === 'src/index.ts' &&
      shared?.id === 'shared-adapter' &&
      pluginOnly === null
    );
  }
  if (id === 'manifest_schema_invalid_diagnostic') {
    const reason = (candidate: unknown, valid: boolean): string => {
      if (typeof candidate !== 'object' || candidate === null) return 'expected a JSON object';
      return valid ? '' : 'missing or invalid fields: id; entry';
    };
    return (
      reason('x', false) === 'expected a JSON object' &&
      reason({}, false) === 'missing or invalid fields: id; entry'
    );
  }
  if (id === 'manifest_read_errors_and_enoent') {
    const classify = (ok: boolean, parseOk: boolean, enoent: boolean): string | null => {
      if (ok) return null;
      if (!parseOk || !enoent) return 'diagnostic';
      return null;
    };
    return (
      classify(false, false, true) === 'diagnostic' &&
      classify(false, true, true) === null &&
      classify(false, true, false) === 'diagnostic'
    );
  }
  if (id === 'describe_module_file') {
    const module = (path: string, manifestId?: string): Record<string, unknown> | null => {
      if (!isModuleFile(path)) return null;
      const root = path.split('/').slice(0, -1).join('/') || '/';
      return {
        id: manifestId ?? toAdapterId(basenameNoExt(path)),
        root,
        entryPath: path,
        version: '0.0.0',
      };
    };
    const out = module('/pkg/src/my-adapter.ts');
    const noManifestId = module('/pkg/src/thing.mjs', undefined);
    return (
      out?.['id'] === 'my-adapter' &&
      out['root'] === '/pkg/src' &&
      noManifestId?.['id'] === 'thing' &&
      module('/pkg/readme.txt') === null
    );
  }
  if (id === 'describe_directory_manifest_id') {
    const idFor = (manifestId: string | undefined, pkgName: unknown, root: string): string =>
      manifestId ?? (typeof pkgName === 'string' ? toAdapterId(pkgName) : toAdapterId(root));
    return (
      idFor('manifest-ad', 'pkg-name', '/r') === 'manifest-ad' &&
      idFor(undefined, 'pkg-name', '/r') === 'pkg-name' &&
      idFor(undefined, undefined, '/r/my-dir') === 'r-my-dir'
    );
  }
  if (id === 'describe_missing_entry_with_manifest') {
    const result = (
      manifestExists: boolean,
      entryExists: boolean,
    ): { nullResult: boolean; diagnostic: boolean } => {
      if (!entryExists) {
        return { nullResult: true, diagnostic: manifestExists };
      }
      return { nullResult: false, diagnostic: false };
    };
    return (
      result(true, false).diagnostic && result(false, false).nullResult && !result(true, true).nullResult
    );
  }
  if (id === 'describe_non_module_or_missing_null') {
    return (
      !isModuleFile('/pkg/a.txt') &&
      isModuleFile('/pkg/a.ts') &&
      isModuleFile('/pkg/a.CJS'.toLowerCase()) &&
      !isModuleFile('/pkg/a.json')
    );
  }
  if (id === 'discover_source_direct_and_children') {
    const discover = (direct: boolean, children: readonly string[]): string[] => {
      if (direct) return ['direct'];
      return children.filter((name) => !name.startsWith('.') && name !== 'node_modules');
    };
    return (
      discover(true, ['a', 'b']).join(',') === 'direct' &&
      discover(false, ['a', '.hidden', 'node_modules', 'b']).join(',') === 'a,b'
    );
  }
  if (id === 'default_sources_order') {
    const sources = [
      { type: 'cli', dir: '/cwd/rel' },
      { type: 'cli', dir: '/abs' },
      { type: 'workspace', dir: '/cwd/adapters' },
      { type: 'workspace', dir: '/cwd/.ansambel/adapters' },
      { type: 'user', dir: '/home/.dirijen/adapters' },
    ];
    return (
      sources.map((s) => `${s.type}:${s.dir}`).join('|') ===
        'cli:/cwd/rel|cli:/abs|workspace:/cwd/adapters|workspace:/cwd/.ansambel/adapters|user:/home/.dirijen/adapters' &&
      RANK['cli'] === 0 &&
      RANK['workspace'] === 1 &&
      RANK['user'] === 2 &&
      RANK['npm'] === 2 &&
      RANK['builtin'] === 4
    );
  }
  if (id === 'discover_rank_dedupe_and_sort') {
    const candidates = [
      { id: 'a', source: 'builtin' },
      { id: 'a', source: 'cli' },
      { id: 'b', source: 'workspace' },
      { id: 'b', source: 'user' },
      { id: 'c', source: 'npm' },
    ];
    const byId = new Map<string, { id: string; source: string }>();
    for (const c of candidates) {
      const prev = byId.get(c.id);
      if (prev === undefined || (RANK[c.source] ?? 0) < (RANK[prev.source] ?? 0)) byId.set(c.id, c);
    }
    const sorted = [...byId.values()].sort(
      (a, b) => (RANK[a.source] ?? 0) - (RANK[b.source] ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return sorted.map((c) => `${c.id}:${c.source}`).join(',') === 'a:cli,b:workspace,c:npm';
  }
  if (id === 'discover_skips_builtin_when_disabled') {
    const include = (noDefault: boolean): string[] => {
      const out = ['user-a'];
      if (!noDefault) out.push('builtin-b');
      return out;
    };
    return include(true).join(',') === 'user-a' && include(false).join(',') === 'user-a,builtin-b';
  }
  if (id === 'builtin_candidates_manifest_and_example_optout') {
    const candidate = (hasManifest: boolean, exampleOptOut: boolean): boolean =>
      hasManifest && !exampleOptOut;
    return candidate(true, false) && candidate(true, true) === false && candidate(false, false) === false;
  }
  if (id === 'builtin_roots_from_injected_and_resource_options') {
    const resolveRoots = (input: {
      noDefault: boolean;
      injected?: readonly string[];
      resourceAdapters?: readonly string[];
    }): readonly string[] => {
      if (input.noDefault) return [];
      return input.injected ?? input.resourceAdapters ?? [];
    };
    return (
      resolveRoots({
        noDefault: false,
        injected: ['/injected/adapters'],
        resourceAdapters: ['/packaged/adapters'],
      }).join(',') === '/injected/adapters' &&
      resolveRoots({ noDefault: false, resourceAdapters: ['/packaged/adapters'] }).join(',') ===
        '/packaged/adapters' &&
      resolveRoots({
        noDefault: true,
        injected: ['/injected/adapters'],
        resourceAdapters: ['/packaged/adapters'],
      }).join(',') === ''
    );
  }
  if (id === 'resolve_icon_containment') {
    const resolveIcon = (root: string, declared: string | undefined): string | null => {
      if (declared === undefined) return null;
      const candidate = resolveContained(root, declared);
      return inside(root, candidate) ? candidate : null;
    };
    return (
      resolveIcon('/pkg', 'assets/light.svg') === '/pkg/assets/light.svg' &&
      resolveIcon('/pkg', '../escape.svg') === null &&
      resolveIcon('/pkg', '/pkg/a.png') === '/pkg/a.png' &&
      resolveIcon('/pkg', undefined) === null
    );
  }
  if (id === 'classify_install_source') {
    const missingFs = {
      stat: async () => {
        throw new Error('ENOENT');
      },
    };
    const existingFs = {
      stat: async () => ({ isFile: () => true }),
    };
    const errorOf = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        return null;
      } catch (error) {
        return error as { status?: number; code?: string; message?: string };
      }
    };
    const blank = await errorOf(() => classifyInstallSource('   ', '/cwd', undefined, missingFs as never));
    const nul = await errorOf(() => classifyInstallSource('a\0b', '/cwd', undefined, missingFs as never));
    const existing = await classifyInstallSource('local', '/cwd', undefined, existingFs as never);
    const pkg = await classifyInstallSource('@scope/adapter-x', '/cwd', undefined, missingFs as never);
    return (
      blank !== null &&
      blank.status === 400 &&
      nul !== null &&
      nul.status === 400 &&
      existing.kind === 'path' &&
      existing.path === '/cwd/local' &&
      pkg.kind === 'package' &&
      pkg.specifier === '@scope/adapter-x'
    );
  }
  if (id === 'classify_install_explicit_kind') {
    const missingFs = {
      stat: async () => {
        throw new Error('ENOENT');
      },
    };
    const existingFs = {
      stat: async () => ({ isFile: () => true }),
    };
    const pkg = await classifyInstallSource('/not/checked', '/cwd', 'package', missingFs as never);
    let pathMissing: { status?: number; message?: string } | null = null;
    try {
      await classifyInstallSource('rel', '/cwd', 'path', missingFs as never);
    } catch (error) {
      pathMissing = error as { status?: number; message?: string };
    }
    const pathExists = await classifyInstallSource('rel', '/cwd', 'path', existingFs as never);
    return (
      pkg.kind === 'package' &&
      pkg.specifier === '/not/checked' &&
      pathMissing !== null &&
      pathMissing.status === 400 &&
      (pathMissing.message ?? '').includes("local harness path 'rel' does not exist") &&
      pathExists.kind === 'path' &&
      pathExists.path === '/cwd/rel'
    );
  }
  if (id === 'package_root_of_walk') {
    const makeFs = (packageJsonDirs: readonly string[]) =>
      ({
        stat: async (path: string) => {
          if (packageJsonDirs.includes(path)) return { isFile: () => true };
          throw new Error('ENOENT');
        },
      }) as never;
    const makeResolver = (entry: string | null) =>
      ({
        resolveEntry: async (_specifier: string, fromDir: string) => {
          void fromDir;
          return entry;
        },
      }) as never;
    const deepRoot = '/pkg';
    const deepEntry = `${deepRoot}/${Array.from({ length: 16 }, (_, i) => `n${i}`).join('/')}/dist/index.js`;
    const resolvedDeep = await packageRootOf(
      'pkg',
      '/cwd',
      makeFs([`${deepRoot}/package.json`]),
      makeResolver(deepEntry),
    );
    const resolvedSimple = await packageRootOf(
      'pkg',
      '/cwd',
      makeFs(['/repo/node_modules/pkg/package.json']),
      makeResolver('/repo/node_modules/pkg/dist/index.js'),
    );
    const unresolved = await packageRootOf('missing', '/cwd', makeFs([]), makeResolver(null));
    const noPackageJson = await packageRootOf(
      'solo',
      '/cwd',
      makeFs([]),
      makeResolver('/repo/solo/index.js'),
    );
    return (
      resolvedDeep === deepRoot &&
      resolvedSimple === '/repo/node_modules/pkg' &&
      unresolved === null &&
      noPackageJson === null
    );
  }
  if (id === 'compute_icon_urls') {
    const compute = (
      root: string,
      light: string | undefined,
      dark: string | undefined,
      files: readonly string[],
    ): { light: string; dark: string } | null => {
      if (light === undefined || dark === undefined) return null;
      const urlFor = (asset: string): string | null => {
        const resolved = resolveContained(root, asset);
        if (!inside(root, resolved)) return null;
        if (!files.includes(resolved)) return null;
        return `/api/adapters/${toAdapterId(basename(root))}/assets/${asset}?rev=77`;
      };
      const l = urlFor(light);
      const d = urlFor(dark);
      return l !== null && d !== null ? { light: l, dark: d } : null;
    };
    const ok = compute('/repo/adapter-foo', 'assets/light.svg', 'assets/dark.png', [
      '/repo/adapter-foo/assets/light.svg',
      '/repo/adapter-foo/assets/dark.png',
    ]);
    const missing = compute('/repo/adapter-foo', 'assets/light.svg', 'assets/missing.png', [
      '/repo/adapter-foo/assets/light.svg',
    ]);
    const escaped = compute('/repo/adapter-foo', '../x.svg', 'assets/dark.png', [
      '/repo/x.svg',
      '/repo/adapter-foo/assets/dark.png',
    ]);
    return (
      ok !== null &&
      ok.light === '/api/adapters/foo/assets/assets/light.svg?rev=77' &&
      missing === null &&
      escaped === null
    );
  }
  if (id === 'read_contained_icon_filters') {
    const filter = (rel: string): boolean => {
      if (
        rel === '' ||
        rel.includes('\0') ||
        rel.includes('\\') ||
        rel.startsWith('/') ||
        rel.split('/').some((s) => s === '' || s === '.' || s === '..')
      )
        return false;
      return ALLOWED_ICON_EXTS.has(extOf(rel));
    };
    return (
      filter('assets/light.svg') &&
      filter('a.PNG'.toLowerCase()) &&
      !filter('logo.bmp') &&
      !filter('../x.svg') &&
      !filter('dir\\x.svg') &&
      !filter('/abs.svg') &&
      !filter('')
    );
  }
  if (id === 'read_contained_icon_containment_and_size') {
    const read = (parentInside: boolean, ok: boolean, size: number): string | null => {
      if (!parentInside) return null;
      if (!ok || size > MAX_ICON_BYTES) return null;
      return 'asset';
    };
    return (
      read(true, true, 100) === 'asset' &&
      read(false, true, 100) === null &&
      read(true, false, 100) === null &&
      read(true, true, MAX_ICON_BYTES) === 'asset' &&
      read(true, true, MAX_ICON_BYTES + 1) === null
    );
  }
  // read_contained_icon_etag
  const etag = `"${Math.trunc(77.9)}-${500}"`;
  return (
    etag === '"77-500"' && MAX_ICON_BYTES === 512 * 1024 && basename('/repo/assets/light.svg') === 'light.svg'
  );
};

export const checkHarnessDiscoveryCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const harnessDiscoveryCasesHold = () => lastCase === 'none' || caseHolds;
