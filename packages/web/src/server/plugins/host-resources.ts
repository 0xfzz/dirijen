/**
 * Host resource layout shared by builtin tools, plugin discovery, harness
 * discovery, and worktree filtering.
 *
 * Host-shipped resources (bundled plugins, builtin skills, builtin harness
 * adapter packages) may live beside a packaged `@dirijen/web` installation or
 * inside a repository/workspace that ships the host. Resolution order:
 *
 *   1. Explicit roots injected by the composition root (`StartOptions`/options).
 *   2. Environment overrides (`DIRIJEN_HOST_RESOURCES` plus resource-specific
 *      directory variables).
 *   3. A `dirijen.host.json` manifest at the package root or an ancestor.
 *   4. Conventional resource directories (`plugins/`, `skills/` with
 *      `.agents/skills/` fallback, `adapters/`) and workspace package roots
 *      discovered from `package.json#workspaces`.
 *
 * Callers never encode a monorepo-relative `../../` path or assume adapter
 * package names; a packaged/embedded host can inject every root explicitly.
 */

import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKSPACE_DIR_NAME as PLATFORM_WORKSPACE_DIR_NAME, STATE_DIR_NAME } from '@dirijen/platform/config';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';

/** Canonical global per-user Dirijen config and state directory (`<home>/.dirijen`). */
export const DIRIJEN_STATE_DIR_NAME = STATE_DIR_NAME;

/** Working-directory folder for project-local Dirijen artifacts and extensions (`<cwd>/.ansambel`). */
export const WORKSPACE_DIR_NAME = PLATFORM_WORKSPACE_DIR_NAME;

/** @deprecated Use {@link WORKSPACE_DIR_NAME}. */
export const LEGACY_WORKSPACE_DIR_NAME = WORKSPACE_DIR_NAME;

/** Directory beneath the workspace root (`<cwd>/.ansambel`) used for coordination git worktrees. */
export const COORD_WORKTREE_DIR_NAME = 'worktrees';

/** Branch prefix used by coordination-owned worktrees. */
export const COORD_BRANCH_PREFIX = 'dirijen/coord/';

/** Optional host resource manifest at a package/repository root. */
export const HOST_RESOURCES_MANIFEST = 'dirijen.host.json';

export interface HostResourcesManifest {
  readonly plugins?: string;
  readonly skills?: string;
  readonly adapters?: readonly string[];
}

export interface HostResourceOptions {
  /** Explicit host resource root; when set, ancestor discovery is not used. */
  readonly root?: string;
  /** Override the bundled plugins directory (trusted `builtin` plugin tier). */
  readonly pluginsDir?: string;
  /** Override the directory holding `<skill>/SKILL.md` folders. */
  readonly skillsDir?: string;
  /** Override directories/packages scanned for host-shipped harness adapters. */
  readonly adapterDirs?: readonly string[];
  /** Anchor for package-relative discovery (embedded hosts and tests). */
  readonly packageRoot?: string;
  /** Environment overrides; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ResolvedHostResources {
  readonly root: string | null;
  readonly pluginsDir: string | null;
  readonly skillsDir: string | null;
  /**
   * Directories that hold harness adapter packages (each root may itself be a
   * package or contain adapter package subdirectories).
   */
  readonly adapterDirs: readonly string[];
}

interface DiscoveredRootResources {
  readonly pluginsDir: string | null;
  readonly skillsDir: string | null;
  readonly adapterDirs: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.trim() === '' ? undefined : value.trim();
}

async function readJsonObject(path: string, fs: FileSystem): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function isDirectory(path: string, fs: FileSystem): Promise<boolean> {
  const info = await fs.stat(path).catch(() => null);
  return info?.isDirectory() === true;
}

function resolveFrom(root: string, path: string): string {
  return isAbsolute(path) ? resolve(path) : resolve(root, path);
}

function parseManifest(value: unknown): HostResourcesManifest | null {
  if (!isRecord(value)) return null;
  const plugins = typeof value['plugins'] === 'string' ? nonEmpty(value['plugins']) : undefined;
  const skills = typeof value['skills'] === 'string' ? nonEmpty(value['skills']) : undefined;
  const rawAdapters = value['adapters'];
  const adapters = Array.isArray(rawAdapters)
    ? rawAdapters.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : typeof rawAdapters === 'string' && nonEmpty(rawAdapters) !== undefined
      ? [rawAdapters]
      : undefined;
  return {
    ...(plugins !== undefined ? { plugins } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(adapters !== undefined ? { adapters } : {}),
  };
}

async function readManifest(root: string, fs: FileSystem): Promise<HostResourcesManifest | null> {
  const path = join(root, HOST_RESOURCES_MANIFEST);
  const info = await fs.stat(path).catch(() => null);
  if (info?.isFile() !== true) return null;
  return parseManifest(await readJsonObject(path, fs));
}

function workspacePatterns(pkg: Record<string, unknown> | null): string[] {
  if (pkg === null) return [];
  const workspaces = pkg['workspaces'];
  if (Array.isArray(workspaces)) {
    return workspaces.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  }
  if (isRecord(workspaces) && Array.isArray(workspaces['packages'])) {
    return workspaces['packages'].filter(
      (item): item is string => typeof item === 'string' && item.trim() !== '',
    );
  }
  return [];
}

async function hasDiscoveryManifest(
  dir: string,
  fileName: string,
  key: string,
  fs: FileSystem,
): Promise<boolean> {
  const manifestInfo = await fs.stat(join(dir, fileName)).catch(() => null);
  if (manifestInfo?.isFile() === true) return true;
  const pkg = await readJsonObject(join(dir, 'package.json'), fs);
  return pkg !== null && pkg[key] !== undefined;
}

async function looksLikePluginsDir(dir: string, fs: FileSystem): Promise<boolean> {
  if (!(await isDirectory(dir, fs))) return false;
  if (await hasDiscoveryManifest(dir, 'dirijen.plugin.json', 'dirijen', fs)) return true;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (await hasDiscoveryManifest(join(dir, entry.name), 'dirijen.plugin.json', 'dirijen', fs)) {
      return true;
    }
  }
  return false;
}

async function looksLikeSkillsDir(dir: string, fs: FileSystem): Promise<boolean> {
  if (!(await isDirectory(dir, fs))) return false;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const skillInfo = await fs.stat(join(dir, entry.name, 'SKILL.md')).catch(() => null);
    if (skillInfo?.isFile() === true) return true;
  }
  return false;
}

async function hasAdapterMarker(dir: string, fs: FileSystem): Promise<boolean> {
  if (!(await isDirectory(dir, fs))) return false;
  const manifestInfo = await fs.stat(join(dir, 'dirijen.adapter.json')).catch(() => null);
  if (manifestInfo?.isFile() === true) return true;
  const pkg = await readJsonObject(join(dir, 'package.json'), fs);
  if (pkg === null) return false;
  if (pkg['dirijenAdapter'] !== undefined) return true;
  const shared = pkg['dirijen'];
  return (
    isRecord(shared) && (typeof shared['contractVersion'] === 'number' || typeof shared['entry'] === 'string')
  );
}

async function looksLikeAdapterRoot(dir: string, fs: FileSystem): Promise<boolean> {
  if (await hasAdapterMarker(dir, fs)) return true;
  if (!(await isDirectory(dir, fs))) return false;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (await hasAdapterMarker(join(dir, entry.name), fs)) return true;
  }
  return false;
}

/** Turn workspace glob patterns into base directories without assuming names. */
async function workspaceAdapterRoots(
  root: string,
  pkg: Record<string, unknown> | null,
  fs: FileSystem,
): Promise<string[]> {
  const roots: string[] = [];
  for (const rawPattern of workspacePatterns(pkg)) {
    const pattern = rawPattern.trim().replace(/^\.\//, '');
    if (pattern === '') continue;
    const wildcard = pattern.indexOf('*');
    let base: string;
    if (wildcard < 0) {
      base = resolve(root, pattern);
    } else {
      const prefix = pattern.slice(0, wildcard).replace(/\/+$/, '');
      base = resolve(root, prefix === '' ? '.' : prefix);
    }
    if (await looksLikeAdapterRoot(base, fs)) roots.push(base);
  }
  return [...new Set(roots)];
}

async function conventionalAdapterRoots(
  root: string,
  pkg: Record<string, unknown> | null,
  fs: FileSystem,
): Promise<string[]> {
  const workspaceRoots = await workspaceAdapterRoots(root, pkg, fs);
  if (workspaceRoots.length > 0) return workspaceRoots;
  const adaptersDir = join(root, 'adapters');
  if (await looksLikeAdapterRoot(adaptersDir, fs)) return [adaptersDir];
  return [];
}

async function discoverAtRoot(root: string, fs: FileSystem): Promise<DiscoveredRootResources> {
  const manifest = await readManifest(root, fs);
  const pkgPath = join(root, 'package.json');
  const pkgInfo = await fs.stat(pkgPath).catch(() => null);
  const pkg = pkgInfo?.isFile() === true ? await readJsonObject(pkgPath, fs) : null;

  let pluginsDir: string | null = null;
  if (manifest?.plugins !== undefined) {
    pluginsDir = resolveFrom(root, manifest.plugins);
  } else if (await looksLikePluginsDir(join(root, 'plugins'), fs)) {
    pluginsDir = join(root, 'plugins');
  }

  let skillsDir: string | null = null;
  if (manifest?.skills !== undefined) {
    skillsDir = resolveFrom(root, manifest.skills);
  } else if (await looksLikeSkillsDir(join(root, 'skills'), fs)) {
    skillsDir = join(root, 'skills');
  } else if (await looksLikeSkillsDir(join(root, '.agents', 'skills'), fs)) {
    skillsDir = join(root, '.agents', 'skills');
  }

  let adapterDirs: string[] = [];
  if (manifest?.adapters !== undefined) {
    adapterDirs = manifest.adapters.map((path) => resolveFrom(root, path));
  } else {
    adapterDirs = await conventionalAdapterRoots(root, pkg, fs);
  }

  return { pluginsDir, skillsDir, adapterDirs };
}

function hasResources(resources: DiscoveredRootResources): boolean {
  return resources.pluginsDir !== null || resources.skillsDir !== null || resources.adapterDirs.length > 0;
}

function defaultPackageAnchor(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function* ancestors(start: string): Generator<string> {
  let dir = resolve(start);
  while (true) {
    yield dir;
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

/** Resolve host-shipped resources from explicit options, manifest, or package layout. */
export async function resolveHostResources(
  options: HostResourceOptions = {},
  fs: FileSystem = nodeFileSystem,
): Promise<ResolvedHostResources> {
  const env = options.env ?? process.env;
  const envPlugins = nonEmpty(env['DIRIJEN_WEB_BUILTIN_PLUGINS_DIR']);
  const envSkills = nonEmpty(env['DIRIJEN_WEB_SKILLS_DIR']);
  const envAdapters = (env['DIRIJEN_WEB_BUILTIN_ADAPTER_DIRS'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
  const envManifestOrRoot = nonEmpty(env['DIRIJEN_HOST_RESOURCES']);

  const explicitPlugins = nonEmpty(options.pluginsDir) ?? envPlugins;
  const explicitSkills = nonEmpty(options.skillsDir) ?? envSkills;
  const explicitAdapters =
    options.adapterDirs !== undefined && options.adapterDirs.length > 0
      ? [...options.adapterDirs]
      : envAdapters;

  let discovered: DiscoveredRootResources = {
    pluginsDir: null,
    skillsDir: null,
    adapterDirs: [],
  };
  let resolvedRoot: string | null = null;

  const rootCandidates: string[] = [];
  let envFileManifest: { root: string; manifest: HostResourcesManifest } | null = null;
  if (envManifestOrRoot !== undefined) {
    const candidate = resolve(envManifestOrRoot);
    const info = await fs.stat(candidate).catch(() => null);
    if (info?.isFile() === true) {
      const manifest = parseManifest(await readJsonObject(candidate, fs));
      if (manifest !== null) envFileManifest = { root: dirname(candidate), manifest };
    } else if (info?.isDirectory() === true) {
      rootCandidates.push(candidate);
    }
  }
  if (options.root !== undefined) {
    rootCandidates.push(resolve(options.root));
  } else if (envFileManifest === null) {
    const anchor = options.packageRoot !== undefined ? resolve(options.packageRoot) : defaultPackageAnchor();
    for (const candidate of ancestors(anchor)) rootCandidates.push(candidate);
  }

  if (envFileManifest !== null) {
    const { root, manifest } = envFileManifest;
    discovered = {
      pluginsDir: manifest.plugins !== undefined ? resolveFrom(root, manifest.plugins) : null,
      skillsDir: manifest.skills !== undefined ? resolveFrom(root, manifest.skills) : null,
      adapterDirs:
        manifest.adapters !== undefined ? manifest.adapters.map((path) => resolveFrom(root, path)) : [],
    };
    if (hasResources(discovered)) resolvedRoot = root;
  }

  if (resolvedRoot === null) {
    for (const candidate of rootCandidates) {
      const resources = await discoverAtRoot(candidate, fs);
      if (!hasResources(resources)) continue;
      discovered = resources;
      resolvedRoot = candidate;
      break;
    }
  }

  const pluginsDir = explicitPlugins !== undefined ? resolve(explicitPlugins) : discovered.pluginsDir;
  const skillsDir = explicitSkills !== undefined ? resolve(explicitSkills) : discovered.skillsDir;
  const adapterDirs = [
    ...new Set(
      explicitAdapters.length > 0
        ? explicitAdapters.map((dir) => resolve(dir))
        : discovered.adapterDirs.map((dir) => resolve(dir)),
    ),
  ];

  return {
    root: resolvedRoot,
    pluginsDir,
    skillsDir,
    adapterDirs,
  };
}
