import { clamp } from '@dirijen/web-sdk';

export const PLUGIN_ID = 'virtual-browser';
export const PAGE_PATH = '/browser';
export const COMMAND_OPEN_ID = 'virtual-browser.open';
export const DEFAULT_TARGET_URL = 'http://localhost:3000/';
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;
export const MAX_VIEWPORT_WIDTH = 2560;
export const MAX_VIEWPORT_HEIGHT = 1600;
export const MIN_VIEWPORT_WIDTH = 320;
export const MIN_VIEWPORT_HEIGHT = 240;
export const MAX_HISTORY_ENTRIES = 24;

export type BrowserState = 'stopped' | 'starting' | 'running' | 'error';

export interface BrowserViewport {
  readonly width: number;
  readonly height: number;
}

export interface BrowserStatus {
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

/** Semantic input the client forwards; the server translates to CDP Input events. */
export type BrowserInputEvent =
  | {
      readonly type: 'mouse';
      readonly action: 'move' | 'down' | 'up';
      readonly x: number;
      readonly y: number;
      readonly button?: 'left' | 'middle' | 'right';
      readonly clickCount?: number;
    }
  | {
      readonly type: 'wheel';
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | {
      readonly type: 'key';
      readonly key: string;
      readonly control?: boolean;
      readonly alt?: boolean;
      readonly meta?: boolean;
      readonly shift?: boolean;
    }
  | { readonly type: 'text'; readonly text: string };

export interface ViewportPreset extends BrowserViewport {
  readonly id: string;
  readonly label: string;
}

export const VIEWPORT_PRESETS: readonly ViewportPreset[] = [
  { id: 'desktop', label: 'Desktop · 1280×800', width: 1280, height: 800 },
  { id: 'laptop', label: 'Laptop · 1440×900', width: 1440, height: 900 },
  { id: 'tablet', label: 'Tablet · 768×1024', width: 768, height: 1024 },
  { id: 'mobile', label: 'Mobile · 390×844', width: 390, height: 844 },
];

export interface VirtualBrowserSettings {
  readonly defaultUrl?: string;
  readonly executablePath?: string;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly idleMinutes?: number;
}

export function clampViewport(width: number, height: number): BrowserViewport {
  const rounded = (value: number, fallback: number, min: number, max: number): number =>
    Math.round(clamp(Number.isFinite(value) ? value : fallback, min, max));
  return {
    width: rounded(width, DEFAULT_VIEWPORT.width, MIN_VIEWPORT_WIDTH, MAX_VIEWPORT_WIDTH),
    height: rounded(height, DEFAULT_VIEWPORT.height, MIN_VIEWPORT_HEIGHT, MAX_VIEWPORT_HEIGHT),
  };
}

export function normalizeSettings(raw: unknown): Required<VirtualBrowserSettings> {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const viewport = clampViewport(
    typeof record['viewportWidth'] === 'number' ? record['viewportWidth'] : DEFAULT_VIEWPORT.width,
    typeof record['viewportHeight'] === 'number' ? record['viewportHeight'] : DEFAULT_VIEWPORT.height,
  );
  const idleMinutes =
    typeof record['idleMinutes'] === 'number' && Number.isFinite(record['idleMinutes'])
      ? Math.min(24 * 60, Math.max(0, Math.round(record['idleMinutes'])))
      : 10;
  return {
    defaultUrl:
      typeof record['defaultUrl'] === 'string' && validateNavigationUrl(record['defaultUrl']).ok
        ? (validateNavigationUrl(record['defaultUrl']) as { url: string }).url
        : DEFAULT_TARGET_URL,
    executablePath: typeof record['executablePath'] === 'string' ? record['executablePath'].trim() : '',
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    idleMinutes,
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
 * web search, and anything else is validated as-is.
 */
export function normalizeTargetUrl(input: string): string | null {
  const text = input.trim();
  if (text === '') return null;
  if (/\s/.test(text)) {
    return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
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
