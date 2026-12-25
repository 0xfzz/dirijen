/**
 * Shell cache-key hashing, HTML asset versioning, and service-worker precache
 * URL derivation.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HARNESS_ICONS,
  HASHED_ASSETS,
  ICON_ASSETS,
  PWA_ICONS,
  PWA_STATIC,
  VERSIONED_ASSETS,
  VERSIONED_NAMES,
} from './manifest.mjs';

const DEFAULT_PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** Content hash of an emitted asset, used as its `?v=` cache key. */
export async function assetVersion(name, publicDir = DEFAULT_PUBLIC) {
  const data = await readFile(join(publicDir, name));
  return sha256Hex(data).slice(0, 12);
}

/** Cache keys for every asset referenced by `index.html`. */
export async function shellVersions(publicDir = DEFAULT_PUBLIC) {
  const versions = {};
  for (const asset of VERSIONED_ASSETS) versions[asset.name] = await assetVersion(asset.name, publicDir);
  return versions;
}

/** One build cache key over the hashed shell files and the emitted PWA/harness icons. */
export async function shellVersion(publicDir = DEFAULT_PUBLIC) {
  const names = [...HASHED_ASSETS.map((asset) => asset.name), ...ICON_ASSETS];
  const chunks = await Promise.all(names.map((name) => readFile(join(publicDir, name))));
  const hasher = createHash('sha256');
  for (const chunk of chunks) hasher.update(chunk);
  return hasher.digest('hex').slice(0, 16);
}

const HTML_ASSET_URL = /\b(src|href)\s*=\s*(["'])\/([^"'?#]+)([^"']*)\2/gi;

/**
 * Add `?v=<hash>` to each versioned asset URL regardless of attribute order or
 * quote style. `seen` lets the caller fail when an asset went unreferenced.
 */
export function versionShellUrls(html, versions) {
  const seen = new Set();
  const rewritten = html.replace(HTML_ASSET_URL, (match, attribute, quote, name, suffix) => {
    if (!VERSIONED_NAMES.has(name)) return match;
    const version = versions[name];
    if (version === undefined) throw new Error(`No build version for shell asset ${name}`);
    const fragment = /#.*$/.exec(suffix)?.[0] ?? '';
    seen.add(name);
    return `${attribute}=${quote}/${name}?v=${version}${fragment}${quote}`;
  });
  return { html: rewritten, seen };
}

/** Fail the build unless the emitted HTML pins every asset the worker precaches. */
export function assertShellVersioning(html, precache) {
  const urls = [...html.matchAll(/\b(?:src|href)\s*=\s*(["'])\/([^"']+)\1/gi)].map((match) => `/${match[2]}`);
  for (const name of VERSIONED_NAMES) {
    const referenced = urls.filter((url) => url === `/${name}` || url.startsWith(`/${name}?`));
    if (referenced.length === 0) throw new Error(`index.html does not reference ${name}`);
    for (const url of referenced) {
      if (!/\?v=[0-9a-f]{12}/.test(url)) throw new Error(`${url} is not build-versioned`);
      if (!precache.includes(url)) throw new Error(`${url} is not in the service-worker precache`);
    }
  }
}

function precacheUrls(versionOf) {
  return [
    '/',
    '/index.html',
    ...VERSIONED_ASSETS.map((asset) => versionOf(asset.name)),
    ...PWA_STATIC.map((name) => `/${name}`),
    ...PWA_ICONS.map((name) => `/icons/${name}`),
    ...HARNESS_ICONS.map((name) => `/icons/harness/${name}`),
  ];
}

/** URLs the service worker precaches: the shell plus the versioned bundles. */
export function shellPrecache(versions) {
  return precacheUrls((name) => {
    const version = versions[name];
    if (version === undefined) throw new Error(`No build version for shell asset ${name}`);
    return `/${name}?v=${version}`;
  });
}

/** The watch shell has no stable build version, so it precaches bare URLs. */
export function devPrecache() {
  return precacheUrls((name) => `/${name}`);
}
