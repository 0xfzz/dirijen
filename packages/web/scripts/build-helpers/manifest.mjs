/**
 * Static shell manifest and brand-template rendering.
 *
 * `SHELL_ASSETS` is the single source of truth for the emitted web root:
 * cleaning, cache-key hashing, HTML versioning, and both precache lists derive
 * from it, so adding a shell file is one edit here.
 */
import { APP_NAME, APP_THEME_COLORS } from '@dirijen/web-sdk/contracts';

/** Assets the previous (vanilla) UI owned. They must not survive into the shell. */
export const STALE = ['ui', 'styles.css'];

/** PWA shell assets emitted next to the bundle. `sw.js` is generated, not copied. */
export const PWA_STATIC = ['manifest.webmanifest'];
export const PWA_ICONS = ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
/**
 * Harness glyphs shipped by the SHELL.
 *
 * Only the neutral fallback lives here: every real brand mark belongs to the
 * adapter package that owns that harness (`packages/adapter-{id}/assets/icon-*.svg`)
 * and is served by the harness manager at `/api/adapters/:id/assets/*`. Shipping
 * vendor marks from the shell is what made `@dirijen/web` hardcoded to five
 * harnesses.
 */
export const HARNESS_ICONS = ['agent-dark.svg', 'agent-light.svg'];

/**
 * Icon assets live at unhashed URLs (`/icons/*`), so they cannot carry a `?v=`
 * cache key. Hashing their bytes into the shell version is what makes an
 * icon-only edit rotate `CACHE_NAME` and evict the previous worker cache.
 */
export const ICON_ASSETS = [
  ...PWA_ICONS.map((name) => `icons/${name}`),
  ...HARNESS_ICONS.map((name) => `icons/harness/${name}`),
];

/**
 * The emitted web root — the single source of truth. Cleaning, cache-key
 * hashing, HTML versioning and both precache lists all derive from this list,
 * so adding a shell file is one edit here.
 *
 * `versioned` files are referenced from `index.html` as `/<name>?v=<hash>`.
 * `hashed` files make up the build cache key; generated/static files are not
 * hashed because they are emitted only after that key is computed.
 */
export const SHELL_ASSETS = [
  { name: 'app.js', versioned: true, hashed: true },
  // No production source maps in the served root: they are build artifacts for
  // local debugging only and previously shipped ~79 MB of `.map` files under
  // `public/` where every remote user could download them.
  { name: 'globals.css', versioned: true, hashed: true },
  { name: 'index.html', versioned: false, hashed: true },
  { name: 'theme-init.js', versioned: true, hashed: true },
  { name: 'sw.js', versioned: false, hashed: false },
  ...PWA_STATIC.map((name) => ({ name, versioned: false, hashed: false })),
];

export const VERSIONED_ASSETS = SHELL_ASSETS.filter((asset) => asset.versioned);
export const HASHED_ASSETS = SHELL_ASSETS.filter((asset) => asset.hashed);
export const VERSIONED_NAMES = new Set(VERSIONED_ASSETS.map((asset) => asset.name));

const BRAND_TOKENS = {
  __DIRIJEN_APP_NAME__: APP_NAME,
  __DIRIJEN_THEME_COLOR_LIGHT__: APP_THEME_COLORS.light,
  __DIRIJEN_THEME_COLOR_DARK__: APP_THEME_COLORS.dark,
};

/**
 * Substitute brand name and theme-color placeholders in HTML/PWA templates from
 * the single `@dirijen/web-sdk` contract source. Fails if a token is malformed
 * or left behind so built output can never ship placeholder text.
 */
export function renderBrandTemplate(template) {
  let rendered = template;
  for (const [token, value] of Object.entries(BRAND_TOKENS)) {
    rendered = rendered.replaceAll(token, value);
  }
  const leftover = [
    ...rendered.matchAll(/__DIRIJEN_(?:APP_NAME|THEME_COLOR_LIGHT|THEME_COLOR_DARK)[A-Z0-9_]*/g),
  ].map((match) => match[0]);
  if (leftover.length > 0) {
    throw new Error(`unresolved brand template tokens: ${[...new Set(leftover)].join(', ')}`);
  }
  return rendered;
}
