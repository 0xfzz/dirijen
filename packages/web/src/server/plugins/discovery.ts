/**
 * Plugin discovery (PRD §7.2 stage 1).
 *
 * Scans the four precedence tiers — builtin, CLI/config, project-local
 * (`./plugins`, `./.dirijen/plugins`), and global user (`~/.dirijen/plugins`) —
 * reading each candidate's manifest from `dirijen.plugin.json` or the `dirijen`
 * key of its `package.json`. Nothing is executed: this module only stats and
 * reads JSON, so a hostile manifest cannot run during discovery.
 *
 * Precedence is computed from the shared `PLUGIN_SOURCE_RANK` table both here
 * (emission order) and in the resolver's dedupe, so callers cannot flip it by
 * passing an unsorted list.
 */

import { join, resolve } from 'node:path';
import { readJsonFile } from '@dirijen/platform';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  type DirijenPluginManifest,
  type DiscoveredPlugin,
  isPluginManifest,
  isRecord,
  PLUGIN_SOURCE_RANK,
  type PluginLayer,
  type PluginSourceType,
} from '@dirijen/web-sdk';

export type { PluginSourceType };

export interface PluginSource {
  readonly type: PluginSourceType;
  /** Root directory that holds plugin subdirectories (or is itself a plugin root). */
  readonly dir: string;
}

const DEFAULT_LAYER: Readonly<Record<PluginSourceType, PluginLayer>> = {
  builtin: 'builtin',
  cli: 'user',
  workspace: 'user',
  user: 'user',
  npm: 'user',
};

/**
 * The effective tier for a discovery source. Host-controlled and authoritative:
 * a manifest's own `layer` is advisory and must never be read instead of this.
 */
export function layerForSource(source: PluginSourceType): PluginLayer {
  return DEFAULT_LAYER[source];
}

const MANIFEST_FILE = 'dirijen.plugin.json';

/** Read `package.json#version` when a manifest does not declare its own version. */
async function packageVersion(dir: string, fs: FileSystem): Promise<string | undefined> {
  const pkgPath = join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return undefined;
  try {
    const pkg = await readJsonFile<unknown>(pkgPath);
    return isRecord(pkg) && typeof pkg['version'] === 'string' ? pkg['version'] : undefined;
  } catch {
    return undefined;
  }
}

/** Parse `dirijen.plugin.json`, else the `dirijen` key of `package.json`. */
export async function readPluginManifest(
  dir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<DirijenPluginManifest | null> {
  const manifestPath = join(dir, MANIFEST_FILE);
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = await readJsonFile<unknown>(manifestPath);
      const candidate = isRecord(parsed) && isRecord(parsed['manifest']) ? parsed['manifest'] : parsed;
      if (isRecord(candidate) && isPluginManifest(candidate)) {
        const manifest: DirijenPluginManifest = candidate;
        const version = manifest.version ?? (await packageVersion(dir, fs));
        return version === undefined ? manifest : { ...manifest, version };
      }
      return null;
    } catch {
      return null;
    }
  }

  const pkgPath = join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = await readJsonFile<unknown>(pkgPath);
    if (!isRecord(pkg) || !isRecord(pkg['dirijen'])) return null;
    const candidate = pkg['dirijen'];
    if (!isPluginManifest(candidate)) return null;
    const manifest: DirijenPluginManifest = candidate;
    const version = manifest.version ?? (typeof pkg['version'] === 'string' ? pkg['version'] : undefined);
    return version === undefined ? manifest : { ...manifest, version };
  } catch {
    return null;
  }
}

async function isDirectory(path: string, fs: FileSystem): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function discoverInSource(source: PluginSource, fs: FileSystem): Promise<DiscoveredPlugin[]> {
  const found: DiscoveredPlugin[] = [];

  const consider = async (dir: string): Promise<void> => {
    const manifest = await readPluginManifest(dir, fs);
    if (!manifest) return;
    // Trust comes from the source, never from the plugin's own claim: a plugin
    // cannot promote itself into `builtin` to defeat --safe-mode.
    const layer = layerForSource(source.type);
    found.push({
      manifest: { ...manifest, layer },
      layer,
      root: dir,
      source: source.type,
    });
  };

  // A source dir may itself be a single plugin root.
  await consider(source.dir);

  let entries: string[];
  try {
    entries = await fs.readdir(source.dir);
  } catch {
    return found;
  }
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    const child = join(source.dir, name);
    if (await isDirectory(child, fs)) await consider(child);
  }
  return found;
}

/**
 * Discover plugins across all sources, highest precedence first. The returned
 * list may contain duplicate ids; `resolvePluginOrder` dedupes keeping the first
 * (highest-precedence) occurrence.
 */
export async function discoverPlugins(
  sources: readonly PluginSource[],
  fs: FileSystem = nodeFileSystem,
): Promise<DiscoveredPlugin[]> {
  const ordered = [...sources].sort((a, b) => PLUGIN_SOURCE_RANK[a.type] - PLUGIN_SOURCE_RANK[b.type]);
  const results: DiscoveredPlugin[] = [];
  for (const source of ordered) {
    results.push(...(await discoverInSource(source, fs)));
  }
  return results;
}

/** Default sources rooted at `cwd` + `home` (with optional host fallback plugins dir). */
export function defaultPluginSources(
  cwd: string,
  home: string,
  cliDirs: readonly string[] = [],
  hostPluginsDir?: string,
  fs: FileSystem = nodeFileSystem,
): PluginSource[] {
  const sources: PluginSource[] = [
    ...cliDirs.map((dir) => ({ type: 'cli' as const, dir })),
    { type: 'workspace', dir: join(cwd, 'plugins') },
    { type: 'workspace', dir: join(cwd, '.ansambel', 'plugins') },
  ];
  if (
    hostPluginsDir !== undefined &&
    resolve(hostPluginsDir) !== resolve(cwd, 'plugins') &&
    resolve(hostPluginsDir) !== resolve(cwd, '.ansambel', 'plugins') &&
    fs.existsSync(hostPluginsDir)
  ) {
    sources.push({ type: 'workspace', dir: hostPluginsDir });
  }
  sources.push({ type: 'user', dir: join(home, '.dirijen', 'plugins') });
  return sources;
}
