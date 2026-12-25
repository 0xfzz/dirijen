/**
 * Canonical plugin API version derived from the shared protocol contract.
 *
 * Plugin manifests declare a semver range (`apiVersion`) checked against this
 * host version. Keeping it here means the host, scaffold, and dev tooling cannot
 * drift from the protocol's `CONTRACT_VERSION`.
 *
 * `@dirijen/platform/config` is browser-safe and pure; APP_VERSION and
 * CONTRACT_VERSION are re-exported here so UI, PWA, and build tooling share one
 * source without importing Node-backed platform helpers.
 */
import { APP_VERSION, CONTRACT_VERSION } from '@dirijen/platform/config';

export { APP_VERSION };

/** Human-readable application name used by chrome, auth, HTML, and PWA surfaces. */
export const APP_NAME = 'Dirijen';

/**
 * Theme/chrome colors shared by index.html meta tags, the PWA manifest, and
 * globals.css `--background`. Keep parity in `web/test/brand-parity.test.ts`.
 */
export const APP_THEME_COLORS = {
  light: '#ffffff',
  dark: '#17171a',
} as const;

export const HOST_API_VERSION = `${CONTRACT_VERSION}.0.0`;
export const DEFAULT_PLUGIN_API_RANGE = `^${HOST_API_VERSION}`;
