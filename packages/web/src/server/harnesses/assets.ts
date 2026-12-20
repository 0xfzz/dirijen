/**
 * Harness asset & icon resolution and contained bounded reading.
 *
 * `computeIconUrls` runs asynchronously during discovery/reload/install so
 * `/api/info` and `/api/adapters` never invoke blocking filesystem stat calls.
 * `readContainedIcon` enforces path containment via `splitSafeSubpath`, `realpath`,
 * and `readBoundedFile(..., { probeOverflow: true })` (O_NOFOLLOW).
 */

import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { type AdapterIconUrls, assetMimeTypeFor } from '@dirijen/web-sdk';
import { isPathInside, readBoundedFile, splitSafeSubpath } from '../files/fs-safety.ts';
import { type DiscoveredHarness, resolveHarnessIcon } from './discovery.ts';

export const MAX_ICON_BYTES = 512 * 1024;

const ALLOWED_ICON_EXTS = new Set(['.svg', '.png', '.webp', '.jpg', '.jpeg']);

export interface ContainedIconAsset {
  readonly body: Buffer;
  readonly mime: string;
  readonly etag: string;
}

/** Resolve cached `iconUrls` asynchronously for a discovered harness. */
export async function computeIconUrls(
  id: string,
  discovered: DiscoveredHarness | undefined,
  fs: FileSystem = nodeFileSystem,
): Promise<AdapterIconUrls | null> {
  if (discovered === undefined) return null;
  const light = resolveHarnessIcon(discovered, 'light');
  const dark = resolveHarnessIcon(discovered, 'dark');
  if (light === null || dark === null) return null;

  const urlFor = async (assetPath: string): Promise<string | null> => {
    const rootResolved = resolve(discovered.root);
    const assetResolved = resolve(assetPath);
    if (!isPathInside(rootResolved, assetResolved)) return null;
    const info = await fs.stat(assetResolved).catch(() => null);
    if (info === null || !info.isFile()) return null;
    const rel = relative(rootResolved, assetResolved).split('\\').join('/');
    return `/api/adapters/${encodeURIComponent(id)}/assets/${rel}?rev=${Math.trunc(info.mtimeMs)}`;
  };

  const [lightUrl, darkUrl] = await Promise.all([urlFor(light), urlFor(dark)]);
  if (lightUrl === null || darkUrl === null) return null;
  return { light: lightUrl, dark: darkUrl };
}

/** Safely read an image asset contained inside a harness package root. */
export async function readContainedIcon(
  discovered: DiscoveredHarness | undefined,
  relPath: string,
  fs: FileSystem = nodeFileSystem,
): Promise<ContainedIconAsset | null> {
  if (discovered === undefined) return null;

  const segments = splitSafeSubpath(relPath, { allowEmpty: false });
  if (segments === null) return null;

  const ext = extname(relPath).toLowerCase();
  if (!ALLOWED_ICON_EXTS.has(ext)) return null;

  const rootReal = await fs.realpath(resolve(discovered.root)).catch(() => null);
  if (rootReal === null) return null;

  const candidate = join(rootReal, ...segments);
  const parentReal = await fs.realpath(dirname(candidate)).catch(() => null);
  if (parentReal === null || !isPathInside(rootReal, parentReal)) return null;

  const safeTarget = join(parentReal, basename(candidate));
  const bounded = await readBoundedFile(safeTarget, MAX_ICON_BYTES, { probeOverflow: true }, fs);
  if (!bounded.ok || bounded.size > MAX_ICON_BYTES) return null;

  return {
    body: bounded.buffer,
    mime: assetMimeTypeFor(safeTarget),
    etag: `"${Math.trunc(bounded.mtimeMs)}-${bounded.size}"`,
  };
}
