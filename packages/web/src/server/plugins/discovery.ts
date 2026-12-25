/**
 * Plugin discovery (PRD §7.2 stage 1).
 *
 * Scans the four precedence tiers — builtin (host-shipped bundled plugins),
 * CLI/config, project-local (`./plugins` and `./.ansambel/plugins`), and
 * global user (`~/.dirijen/plugins`) — reading each candidate's
 * manifest from `dirijen.plugin.json` or the `dirijen` key of its
 * `package.json`. Nothing is executed: this module only stats and reads JSON,
 * so a hostile manifest cannot run during discovery.
 *
 * Precedence is computed from the shared `PLUGIN_SOURCE_RANK` table both here
 * (emission order) and in the resolver's dedupe, so callers cannot flip it by
 * passing an unsorted list.
 */

import { join, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  type DirijenPluginManifest,
  type DiscoveredPlugin,
  PLUGIN_SOURCE_RANK,
  type PluginLayer,
  type PluginSourceType,
} from '@dirijen/web-sdk';
import { readPluginManifestResult } from '@dirijen/web-sdk/server';
import { DIRIJEN_STATE_DIR_NAME, WORKSPACE_DIR_NAME } from './host-resources.ts';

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

/**
 * Parse `dirijen.plugin.json`, else `package.json#dirijen` through the shared
 * SDK manifest reader so host discovery, dev tooling, and scaffolding agree.
 */
export async function readPluginManifest(
  dir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<DirijenPluginManifest | null> {
  return (await readPluginManifestResult(dir, fs)).manifest;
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

/**
 * Default sources rooted at `cwd` + `home`, plus the host-shipped bundled
 * plugins dir (trusted `builtin` tier) when present.
 *
 * The bundled dir is never conflated with a project-local workspace source: a
 * workspace plugin declaring `layer: 'builtin'` stays `user` tier, while the
 * host-controlled bundle boots under `--safe-mode`.
 */
export function defaultPluginSources(
  cwd: string,
  home: string,
  cliDirs: readonly string[] = [],
  builtinPluginsDir?: string,
  fs: FileSystem = nodeFileSystem,
): PluginSource[] {
  const sources: PluginSource[] = [];
  const builtinDir =
    builtinPluginsDir !== undefined && fs.existsSync(builtinPluginsDir) ? resolve(builtinPluginsDir) : null;
  if (builtinDir !== null) {
    sources.push({ type: 'builtin', dir: builtinDir });
  }
  for (const dir of cliDirs) {
    sources.push({ type: 'cli', dir });
  }
  const workspaceDirs = [join(cwd, 'plugins'), join(cwd, WORKSPACE_DIR_NAME, 'plugins')];
  for (const dir of workspaceDirs) {
    if (builtinDir !== null && resolve(dir) === builtinDir) continue;
    sources.push({ type: 'workspace', dir });
  }
  sources.push({ type: 'user', dir: join(home, DIRIJEN_STATE_DIR_NAME, 'plugins') });
  return sources;
}
