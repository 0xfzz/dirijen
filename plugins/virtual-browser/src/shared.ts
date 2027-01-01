import { DEFAULT_WEB_PORT } from '@dirijen/platform/config';
import {
  clampNumber,
  DEFAULT_PLUGIN_IDLE_MINUTES,
  MAX_PLUGIN_IDLE_MINUTES,
  type PluginMediaState,
  type PluginMediaStatus,
} from '@dirijen/plugin-annotation/runtime';
import { clamp, isRecord } from '@dirijen/web-sdk';

export const PLUGIN_ID = 'virtual-browser';
export const PAGE_PATH = '/browser';
export const COMMAND_OPEN_ID = 'virtual-browser.open';
export const MAX_HISTORY_ENTRIES = 24;
export const DEFAULT_SEARCH_URL_TEMPLATE = 'https://duckduckgo.com/?q={query}';

export type BrowserState = PluginMediaState;

export interface BrowserViewport {
  readonly width: number;
  readonly height: number;
}

export interface BrowserStatus extends PluginMediaStatus {
  readonly state: BrowserState;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly viewport: BrowserViewport;
  readonly browserPath: string | null;
  readonly error: string | null;
}

export interface BrowserFrameResponse extends BrowserStatus {
  readonly seq: number;
  /** Base64 JPEG when a new frame arrived since the client's `after` seq, else null. */
  readonly dataBase64: string | null;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly capturedAt: number;
}

export interface BrowserScreenshotResponse {
  readonly pngBase64: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly title: string;
  readonly capturedAt: number;
}

export type {
  BrowserInputContext,
  BrowserInputEvent,
  BrowserInputType,
  BrowserKeyInput,
  BrowserMouseInput,
  BrowserTextInput,
  BrowserWheelInput,
} from './input-specs.ts';
export {
  applyBrowserInput,
  BROWSER_INPUT_TYPES,
  browserInputEnvelopeSchema,
  encodeBrowserInput,
  INPUT_SPECS,
  parseBrowserInput,
} from './input-specs.ts';

export interface ViewportPreset extends BrowserViewport {
  readonly id: string;
  readonly label: string;
}

export const BROWSER_CLIENT_TIMING = {
  framePollTimeoutMs: 12_000,
  runningFramePollDelayMs: 100,
  idleFramePollDelayMs: 1_500,
  errorPollDelayMs: 2_000,
  moveThrottleMs: 40,
  doubleEscapeMs: 800,
} as const;

export const BROWSER_SERVER_TIMING = {
  frameDefaultTimeoutMs: 12_000,
  frameMaxTimeoutMs: 25_000,
} as const;

export interface VirtualBrowserSettings {
  readonly defaultUrl?: string;
  readonly executablePath?: string;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly idleMinutes?: number;
  readonly searchUrlTemplate?: string;
  readonly hostPort?: number;
}

/**
 * Single typed settings spec for virtual-browser. Defaults/ranges are
 * parity-tested against `dirijen.plugin.json` and consumed by
 * `normalizeSettings`; the host port default derives from platform config.
 */
export const VIRTUAL_BROWSER_SETTINGS_SPEC = {
  defaultUrl: { type: 'string', default: 'http://localhost:3000/' },
  executablePath: { type: 'string', default: '' },
  viewportWidth: { type: 'number', default: 1280, minimum: 320, maximum: 2560, integer: true },
  viewportHeight: { type: 'number', default: 800, minimum: 240, maximum: 1600, integer: true },
  idleMinutes: {
    type: 'number',
    default: DEFAULT_PLUGIN_IDLE_MINUTES,
    minimum: 0,
    maximum: MAX_PLUGIN_IDLE_MINUTES,
    integer: true,
  },
  searchUrlTemplate: { type: 'string', default: DEFAULT_SEARCH_URL_TEMPLATE },
  hostPort: { type: 'number', default: DEFAULT_WEB_PORT, minimum: 1, maximum: 65535, integer: true },
} as const;

export const DEFAULT_TARGET_URL = VIRTUAL_BROWSER_SETTINGS_SPEC.defaultUrl.default;
export const DEFAULT_VIEWPORT = {
  width: VIRTUAL_BROWSER_SETTINGS_SPEC.viewportWidth.default,
  height: VIRTUAL_BROWSER_SETTINGS_SPEC.viewportHeight.default,
} as const;
export const DEFAULT_HOST_PORT = VIRTUAL_BROWSER_SETTINGS_SPEC.hostPort.default;

export const VIEWPORT_PRESETS: readonly ViewportPreset[] = [
  { id: 'desktop', label: 'Desktop · 1280 × 800', width: 1280, height: 800 },
  { id: 'laptop', label: 'Laptop · 1440 × 900', width: 1440, height: 900 },
  { id: 'tablet', label: 'Tablet · 768 × 1024', width: 768, height: 1024 },
  { id: 'mobile', label: 'Phone · 390 × 844', width: 390, height: 844 },
];

export function clampViewport(width: number, height: number): BrowserViewport {
  const spec = VIRTUAL_BROWSER_SETTINGS_SPEC;
  return {
    width: clampNumber(
      width,
      spec.viewportWidth.default,
      spec.viewportWidth.minimum,
      spec.viewportWidth.maximum,
      {
        integer: true,
      },
    ),
    height: clampNumber(
      height,
      spec.viewportHeight.default,
      spec.viewportHeight.minimum,
      spec.viewportHeight.maximum,
      { integer: true },
    ),
  };
}

/** Validate a search URL template (`{query}` placeholder); empty disables search. */
export function validateSearchUrlTemplate(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (!trimmed.includes('{query}')) return null;
  try {
    const candidate = new URL(trimmed.replaceAll('{query}', 'test'));
    if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return trimmed;
}

/** Build the configured web-search URL for free-form input, or `null` when disabled. */
export function searchUrlFor(template: string, query: string): string | null {
  const validated = validateSearchUrlTemplate(template);
  if (validated === null || validated === '') return null;
  return validated.replaceAll('{query}', encodeURIComponent(query));
}

export function normalizeSettings(raw: unknown): Required<VirtualBrowserSettings> {
  const record = isRecord(raw) ? raw : {};
  const spec = VIRTUAL_BROWSER_SETTINGS_SPEC;
  const viewport = clampViewport(
    typeof record['viewportWidth'] === 'number' ? record['viewportWidth'] : spec.viewportWidth.default,
    typeof record['viewportHeight'] === 'number' ? record['viewportHeight'] : spec.viewportHeight.default,
  );
  const defaultUrlValidation =
    typeof record['defaultUrl'] === 'string' ? validateNavigationUrl(record['defaultUrl']) : undefined;
  const defaultUrl = defaultUrlValidation?.ok ? defaultUrlValidation.url : spec.defaultUrl.default;
  const rawSearch = record['searchUrlTemplate'];
  const searchUrlTemplate =
    typeof rawSearch === 'string'
      ? rawSearch.trim() === ''
        ? ''
        : (validateSearchUrlTemplate(rawSearch) ?? spec.searchUrlTemplate.default)
      : spec.searchUrlTemplate.default;
  return {
    defaultUrl,
    executablePath: typeof record['executablePath'] === 'string' ? record['executablePath'].trim() : '',
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    idleMinutes: clampNumber(
      record['idleMinutes'],
      spec.idleMinutes.default,
      spec.idleMinutes.minimum,
      spec.idleMinutes.maximum,
      { integer: true },
    ),
    searchUrlTemplate,
    hostPort: clampNumber(
      record['hostPort'],
      spec.hostPort.default,
      spec.hostPort.minimum,
      spec.hostPort.maximum,
      { integer: true },
    ),
  };
}

/**
 * Hostnames a navigable page must never be pointed at: cloud instance
 * metadata endpoints. The virtual browser exists to reach the host's own
 * dev servers, so loopback and private LAN addresses stay allowed.
 */
const BLOCKED_HOSTNAMES = new Set(['metadata.google.internal', 'metadata', 'instance-data']);

/** Link-local / metadata ranges (IMDS on every cloud) that localhost browsing never needs. */
function isBlockedIpv4Host(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (match === null) return false;
  const [a, b, c] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 incl. 169.254.169.254 IMDS
  if (hostname === '100.100.100.200') return true; // Alibaba metadata
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay (deprecated anycast)
  return false;
}

/** Convert `::ffff:a.b.c.d` or `::ffff:xxxx:yyyy` (WHATWG URL normalized) to dotted-decimal IPv4. */
function extractMappedIpv4(hostname: string): string | null {
  const match = /^::ffff:(.+)$/.exec(hostname);
  if (match === null) return null;
  const tail = match[1] as string;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) return tail;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (hex === null) return null;
  const hi = Number.parseInt(hex[1] as string, 16);
  const lo = Number.parseInt(hex[2] as string, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export type NavigationValidation =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: string };

/** Validate a fully-formed target URL for navigation inside the virtual browser. */
export function validateNavigationUrl(input: string): NavigationValidation {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'Not a valid URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `Only http(s) pages can be opened (got ${url.protocol.replace(/:$/, '')}).` };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'URLs with embedded credentials are not allowed.' };
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === '') return { ok: false, reason: 'URL has no host.' };
  const mappedIpv4 = extractMappedIpv4(hostname);
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    isBlockedIpv4Host(hostname) ||
    (mappedIpv4 !== null && isBlockedIpv4Host(mappedIpv4)) ||
    hostname === 'fd00:ec2::254'
  ) {
    return { ok: false, reason: 'Cloud metadata endpoints are blocked.' };
  }
  return { ok: true, url: url.toString() };
}

/**
 * Turn free-form address-bar text into a navigable URL: bare hosts and
 * `localhost:5173`-style input gain `http://`, multi-word input becomes a
 * configured web search (or `null` when disabled), and anything else is
 * validated as-is.
 */
export function normalizeTargetUrl(
  input: string,
  options: { readonly searchUrlTemplate?: string | undefined } = {},
): string | null {
  const text = input.trim();
  if (text === '') return null;
  if (/\s/.test(text)) {
    return searchUrlFor(options.searchUrlTemplate ?? DEFAULT_SEARCH_URL_TEMPLATE, text);
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  const validated = validateNavigationUrl(candidate);
  return validated.ok ? validated.url : null;
}

/** Map a pointer position over the rendered frame image back to virtual-viewport pixels. */
export function mapClientPoint(input: {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rectWidth: number;
  readonly rectHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}): { x: number; y: number } {
  const scaleX = input.rectWidth > 0 ? input.viewportWidth / input.rectWidth : 1;
  const scaleY = input.rectHeight > 0 ? input.viewportHeight / input.rectHeight : 1;
  return {
    x: clamp(Math.round(input.offsetX * scaleX), 0, input.viewportWidth - 1),
    y: clamp(Math.round(input.offsetY * scaleY), 0, input.viewportHeight - 1),
  };
}

/** Most-recent-first address history, deduplicated and capped. */
export function pushHistory(history: readonly string[], url: string): string[] {
  if (url === '' || url === 'about:blank') return [...history];
  return [url, ...history.filter((entry) => entry !== url)].slice(0, MAX_HISTORY_ENTRIES);
}

export interface QuickPickDisplay {
  readonly url: string;
  readonly label: string;
  readonly detail: string | null;
  readonly isLocal: boolean;
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local');
}

function quickPickKey(raw: string): string {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port = parsed.port === '' ? '' : `:${parsed.port}`;
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${host}${port}${path}${parsed.search}`;
  } catch {
    return raw.trim().toLowerCase().replace(/\/+$/, '');
  }
}

/** Collapse near-duplicate history URLs (e.g. `www.example.com` vs `example.com`) while preserving order. */
export function dedupeQuickPicks(urls: readonly string[], limit = 5): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === 'about:blank') continue;
    const key = quickPickKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

/** Split a URL into a calm host label and optional path detail for quick-pick lists. */
export function formatPickDisplay(url: string): QuickPickDisplay {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    const label = parsed.port === '' ? host : `${host}:${parsed.port}`;
    const pathAndSearch = `${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`;
    return {
      url,
      label,
      detail: pathAndSearch === '' ? null : pathAndSearch,
      isLocal: isLocalHostname(parsed.hostname),
    };
  } catch {
    return {
      url,
      label: url.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      detail: null,
      isLocal: false,
    };
  }
}
