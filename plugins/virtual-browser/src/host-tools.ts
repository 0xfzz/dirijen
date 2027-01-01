/**
 * Data-driven Chromium discovery tables and locator logic.
 *
 * OS-specific fixed paths, cache root layouts, env override names, and PATH
 * executable names live as data here; `HostToolLocator` performs the injected
 * env/fs checks so tests can simulate Linux, macOS, and Windows hosts.
 */

import {
  createHostToolLocator,
  type HostToolLocator,
  type PlatformCandidateTable,
  platformCandidates,
} from '@dirijen/plugin-annotation/server';
import type { PluginHostPorts } from '@dirijen/web-sdk/server';

export const BROWSER_ENV_KEYS = {
  executable: 'DIRIJEN_VIRTUAL_BROWSER_EXECUTABLE',
  chromePath: 'CHROME_PATH',
  playwrightBrowsers: 'PLAYWRIGHT_BROWSERS_PATH',
  noSandbox: 'DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX',
} as const;

export const BROWSER_PATH_EXECUTABLES = [
  'chromium',
  'chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  'chrome',
] as const;

export interface CacheRootSpec {
  readonly env?: string | undefined;
  readonly append?: readonly string[] | undefined;
  /** When `env` is unset, fall back to the injected home directory. */
  readonly fallbackToHome?: boolean | undefined;
}

export interface CacheLayoutSpec {
  readonly pattern: RegExp;
  readonly parts: readonly string[];
}

export const BROWSER_PLAYWRIGHT_ROOTS: readonly CacheRootSpec[] = [
  { env: BROWSER_ENV_KEYS.playwrightBrowsers },
  { env: 'HOME', append: ['.cache', 'ms-playwright'], fallbackToHome: true },
  { env: 'LOCALAPPDATA', append: ['ms-playwright'] },
];

export const BROWSER_PLAYWRIGHT_LAYOUTS: readonly CacheLayoutSpec[] = [
  {
    pattern: /^chromium_headless_shell-(\d+)$/,
    parts: ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
  },
  { pattern: /^chromium_headless_shell-(\d+)$/, parts: ['chrome-linux', 'headless_shell'] },
  { pattern: /^chromium-(\d+)$/, parts: ['chrome-linux64', 'chrome'] },
  { pattern: /^chromium-(\d+)$/, parts: ['chrome-linux', 'chrome'] },
  { pattern: /^chromium-(\d+)$/, parts: ['chrome-win64', 'chrome.exe'] },
  {
    pattern: /^chromium-(\d+)$/,
    parts: [
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    ],
  },
];

export const BROWSER_PUPPETEER_ROOTS: readonly CacheRootSpec[] = [
  { env: 'HOME', append: ['.cache', 'puppeteer', 'chrome'], fallbackToHome: true },
  { env: 'LOCALAPPDATA', append: ['puppeteer', 'chrome'] },
];

export const BROWSER_PUPPETEER_LAYOUTS: readonly CacheLayoutSpec[] = [
  { pattern: /^linux-(\d+)\./, parts: ['chrome-linux64', 'chrome'] },
  { pattern: /^linux-(\d+)\./, parts: ['chrome-linux', 'chrome'] },
  { pattern: /^win-(\d+)\./, parts: ['chrome-win64', 'chrome.exe'] },
  {
    pattern: /^mac-(\d+)\./,
    parts: [
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    ],
  },
];

export const BROWSER_FIXED_PATHS: PlatformCandidateTable = {
  linux: [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/opt/homebrew/bin/chromium',
    '/usr/local/bin/chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Chromium\\Application\\chrome.exe',
  ],
};

function cacheRoots(locator: HostToolLocator, specs: readonly CacheRootSpec[]): string[] {
  const roots: string[] = [];
  for (const spec of specs) {
    let base = spec.env === undefined ? undefined : locator.envValue(spec.env);
    if (base === undefined && spec.fallbackToHome === true) base = locator.env.homedir();
    if (base === undefined || base === '') continue;
    roots.push(locator.fs.join(base, ...(spec.append ?? [])));
  }
  return roots;
}

async function cacheExecutables(
  locator: HostToolLocator,
  rootSpecs: readonly CacheRootSpec[],
  layouts: readonly CacheLayoutSpec[],
): Promise<string[]> {
  const candidates: string[] = [];
  for (const root of cacheRoots(locator, rootSpecs)) {
    for (const layout of layouts) {
      const entry = await locator.newestCacheEntry(root, layout.pattern);
      if (entry !== null) candidates.push(locator.fs.join(root, entry, ...layout.parts));
    }
  }
  const executable: string[] = [];
  for (const candidate of candidates) {
    if (await locator.fs.isExecutable(candidate)) executable.push(candidate);
  }
  return executable;
}

/**
 * Locate a Chromium-family executable: explicit setting / env override,
 * then PATH browsers, then Playwright/Puppeteer download caches, then
 * OS-specific fixed app paths.
 */
export async function locateBrowserExecutable(
  explicitPath: string | undefined,
  host: Pick<PluginHostPorts, 'fs' | 'env'>,
): Promise<string | null> {
  const locator = createHostToolLocator({ fs: host.fs, env: host.env });
  const explicit =
    explicitPath?.trim() ||
    locator.envValue(BROWSER_ENV_KEYS.executable) ||
    locator.envValue(BROWSER_ENV_KEYS.chromePath);
  if (explicit !== undefined && explicit !== '') {
    return (await locator.fs.isExecutable(explicit)) ? explicit : null;
  }
  const onPath = await locator.findOnPath({ names: BROWSER_PATH_EXECUTABLES });
  if (onPath !== null) return onPath;
  for (const candidate of await cacheExecutables(
    locator,
    BROWSER_PLAYWRIGHT_ROOTS,
    BROWSER_PLAYWRIGHT_LAYOUTS,
  )) {
    return candidate;
  }
  for (const candidate of await cacheExecutables(
    locator,
    BROWSER_PUPPETEER_ROOTS,
    BROWSER_PUPPETEER_LAYOUTS,
  )) {
    return candidate;
  }
  for (const candidate of platformCandidates(BROWSER_FIXED_PATHS, locator.platform)) {
    if (await locator.fs.isExecutable(candidate)) return candidate;
  }
  return null;
}
