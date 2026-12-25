/**
 * Shared plugin/adapter manifest reader used by host discovery, dev tooling,
 * and scaffolding.
 *
 * Every consumer resolves the same manifest shapes through this module:
 *   - plugins:  `dirijen.plugin.json` (optionally `{ manifest }`), else
 *               `package.json#dirijen`
 *   - adapters: `dirijen.adapter.json` (optionally `{ manifest }`), else
 *               `package.json#dirijenAdapter`, then `package.json#dirijen`
 *
 * The reader is I/O-port based (`FileSystem`) and returns structured
 * diagnostics instead of throwing, so each host can map failures onto its own
 * error taxonomy while validation stays identical.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { isRecord } from '@dirijen/protocol';
import {
  type DirijenAdapterManifest,
  isAdapterManifest,
  validateAdapterManifest,
} from '../adapters/manifest.ts';
import { type DirijenPluginManifest, isPluginManifest, validatePluginManifest } from './manifest.ts';

export const PLUGIN_MANIFEST_FILE = 'dirijen.plugin.json';
export const PLUGIN_MANIFEST_PACKAGE_KEY = 'dirijen';
export const ADAPTER_MANIFEST_FILE = 'dirijen.adapter.json';
export const ADAPTER_MANIFEST_PACKAGE_KEY = 'dirijenAdapter';
/** Adapter package keys, in precedence order. `dirijen` is the shared package key. */
export const ADAPTER_MANIFEST_PACKAGE_KEYS = [ADAPTER_MANIFEST_PACKAGE_KEY, 'dirijen'] as const;

export type ManifestDiagnosticKind = 'read' | 'parse' | 'schema';

export interface ManifestDiagnostic {
  readonly kind: ManifestDiagnosticKind;
  readonly path: string;
  readonly cause?: unknown;
  readonly reason?: string;
}

export interface PackageJsonReadResult {
  readonly pkg: Record<string, unknown> | null;
  readonly diagnostics: readonly ManifestDiagnostic[];
}

export interface PluginManifestReadResult extends PackageJsonReadResult {
  readonly manifest: DirijenPluginManifest | null;
  readonly sourcePath: string | null;
}

export interface AdapterManifestReadResult extends PackageJsonReadResult {
  readonly manifest: DirijenAdapterManifest | null;
  readonly sourcePath: string | null;
}

type JsonFileRead =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly diagnostic: ManifestDiagnostic }
  | null;

/** Join a directory and file name without pulling a Node-only path module. */
function joinManifestPath(dir: string, file: string): string {
  const trimmed = dir.replace(/[\\/]+$/, '');
  const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return trimmed === '' ? `${separator}${file}` : `${trimmed}${separator}${file}`;
}

function isNotFoundError(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause as { code?: unknown }).code === 'ENOENT'
  );
}

async function readJsonFileDetailed(path: string, fs: FileSystem): Promise<JsonFileRead> {
  const info = await fs.stat(path).catch(() => null);
  if (info?.isFile() !== true) return null;
  let raw: string;
  try {
    raw = await fs.readFile(path, 'utf8');
  } catch (cause) {
    return { ok: false, diagnostic: { kind: 'read', path, cause } };
  }
  try {
    const value: unknown = JSON.parse(raw);
    return { ok: true, value };
  } catch (cause) {
    return { ok: false, diagnostic: { kind: 'parse', path, cause } };
  }
}

/** Read a directory's `package.json` object and any read/parse diagnostics. */
export async function readPackageJsonResult(
  dir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<PackageJsonReadResult> {
  const path = joinManifestPath(dir, 'package.json');
  const result = await readJsonFileDetailed(path, fs);
  if (result === null) return { pkg: null, diagnostics: [] };
  if (!result.ok) {
    if (isNotFoundError(result.diagnostic.cause)) return { pkg: null, diagnostics: [] };
    return { pkg: null, diagnostics: [result.diagnostic] };
  }
  return { pkg: isRecord(result.value) ? result.value : null, diagnostics: [] };
}

function unwrapManifest(parsed: unknown): unknown {
  return isRecord(parsed) && isRecord(parsed['manifest']) ? parsed['manifest'] : parsed;
}

function packageVersionOf(pkg: Record<string, unknown> | null): string | undefined {
  const version = pkg?.['version'];
  return typeof version === 'string' && version.trim() !== '' ? version : undefined;
}

function pluginSchemaReason(candidate: unknown): string {
  if (!isRecord(candidate)) return 'expected a JSON object';
  const problems = validatePluginManifest(candidate);
  return problems.length > 0
    ? `missing or invalid fields: ${problems.join('; ')}`
    : 'manifest failed validation';
}

function adapterSchemaReason(candidate: unknown): string {
  if (!isRecord(candidate)) return 'expected a JSON object';
  const problems = validateAdapterManifest(candidate);
  return problems.length > 0
    ? `missing or invalid fields: ${problems.join('; ')}`
    : 'manifest failed validation';
}

function withPluginVersion(
  manifest: DirijenPluginManifest,
  pkgVersion: string | undefined,
): DirijenPluginManifest {
  const version = manifest.version ?? pkgVersion;
  return version === undefined ? manifest : { ...manifest, version };
}

/** Read a plugin manifest from `dirijen.plugin.json` or `package.json#dirijen`. */
export async function readPluginManifestResult(
  dir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<PluginManifestReadResult> {
  const pkgResult = await readPackageJsonResult(dir, fs);
  const pkg = pkgResult.pkg;
  const diagnostics: ManifestDiagnostic[] = [...pkgResult.diagnostics];
  const pkgVersion = packageVersionOf(pkg);
  const manifestPath = joinManifestPath(dir, PLUGIN_MANIFEST_FILE);
  const manifestFile = await readJsonFileDetailed(manifestPath, fs);

  if (manifestFile !== null) {
    if (!manifestFile.ok) {
      return {
        manifest: null,
        sourcePath: null,
        pkg,
        diagnostics: [...diagnostics, manifestFile.diagnostic],
      };
    }
    const candidate = unwrapManifest(manifestFile.value);
    if (isPluginManifest(candidate)) {
      return {
        manifest: withPluginVersion(candidate, pkgVersion),
        sourcePath: manifestPath,
        pkg,
        diagnostics,
      };
    }
    diagnostics.push({ kind: 'schema', path: manifestPath, reason: pluginSchemaReason(candidate) });
    return { manifest: null, sourcePath: null, pkg, diagnostics };
  }

  const declared = pkg?.[PLUGIN_MANIFEST_PACKAGE_KEY];
  if (declared !== undefined) {
    const sourcePath = `${joinManifestPath(dir, 'package.json')}#${PLUGIN_MANIFEST_PACKAGE_KEY}`;
    if (isPluginManifest(declared)) {
      return {
        manifest: withPluginVersion(declared, pkgVersion),
        sourcePath,
        pkg,
        diagnostics,
      };
    }
    diagnostics.push({ kind: 'schema', path: sourcePath, reason: pluginSchemaReason(declared) });
  }
  return { manifest: null, sourcePath: null, pkg, diagnostics };
}

function isAdapterishPackageEntry(value: unknown): boolean {
  return isRecord(value) && ('contractVersion' in value || 'entry' in value);
}

/** Read an adapter manifest from `dirijen.adapter.json` or `package.json#dirijen[Adapter]`. */
export async function readAdapterManifestResult(
  dir: string,
  fs: FileSystem = nodeFileSystem,
): Promise<AdapterManifestReadResult> {
  const pkgResult = await readPackageJsonResult(dir, fs);
  const pkg = pkgResult.pkg;
  const diagnostics: ManifestDiagnostic[] = [...pkgResult.diagnostics];
  const manifestPath = joinManifestPath(dir, ADAPTER_MANIFEST_FILE);
  const manifestFile = await readJsonFileDetailed(manifestPath, fs);

  if (manifestFile !== null) {
    if (!manifestFile.ok) {
      return {
        manifest: null,
        sourcePath: null,
        pkg,
        diagnostics: [...diagnostics, manifestFile.diagnostic],
      };
    }
    const candidate = unwrapManifest(manifestFile.value);
    if (isAdapterManifest(candidate)) {
      return { manifest: candidate, sourcePath: manifestPath, pkg, diagnostics };
    }
    diagnostics.push({ kind: 'schema', path: manifestPath, reason: adapterSchemaReason(candidate) });
    return { manifest: null, sourcePath: null, pkg, diagnostics };
  }

  for (const key of ADAPTER_MANIFEST_PACKAGE_KEYS) {
    const declared = pkg?.[key];
    if (declared === undefined) continue;
    const sourcePath = `${joinManifestPath(dir, 'package.json')}#${key}`;
    if (isAdapterManifest(declared)) {
      return { manifest: declared, sourcePath, pkg, diagnostics };
    }
    // A plugin-shaped `package.json#dirijen` is not an adapter declaration.
    if (key === ADAPTER_MANIFEST_PACKAGE_KEY || isAdapterishPackageEntry(declared)) {
      diagnostics.push({ kind: 'schema', path: sourcePath, reason: adapterSchemaReason(declared) });
      return { manifest: null, sourcePath: null, pkg, diagnostics };
    }
  }
  return { manifest: null, sourcePath: null, pkg, diagnostics };
}
