/**
 * Minimal Chrome DevTools Protocol client: enough to drive one headless
 * Chromium page (navigate, screencast, input, history) over a WebSocket,
 * plus discovery/launch of a local Chromium-family executable. No
 * puppeteer/playwright dependency — the browser binary is the only external
 * requirement, and it is found on PATH or in the usual local caches.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accessSync,
  constants as fsConstants,
  mkdtemp,
  readdirSync,
  readFileSync,
} from '@dirijen/platform/fs';
import type { BrowserViewport } from './shared.ts';

export type CdpEventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

interface PendingCall {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const CDP_CALL_TIMEOUT_MS = 30_000;

export class CdpClient {
  readonly #pending = new Map<number, PendingCall>();
  readonly #listeners = new Set<CdpEventListener>();
  #nextId = 1;

  readonly #socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
  }

  static connect(url: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('Timed out connecting to Chromium DevTools.'));
      }, 15_000);
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve(new CdpClient(socket));
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('Could not connect to Chromium DevTools websocket.'));
        },
        { once: true },
      );
    });
  }

  /** Wire message handling after construction (socket is already open). */
  attach(): void {
    this.#socket.addEventListener('message', (event) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (typeof message['id'] === 'number') {
        const pending = this.#pending.get(message['id']);
        if (pending === undefined) return;
        this.#pending.delete(message['id']);
        clearTimeout(pending.timer);
        if (message['error'] !== undefined) {
          const detail =
            typeof message['error'] === 'object' && message['error'] !== null
              ? String((message['error'] as { message?: unknown }).message ?? 'CDP error')
              : 'CDP error';
          pending.reject(new Error(detail));
        } else {
          pending.resolve(
            typeof message['result'] === 'object' && message['result'] !== null
              ? (message['result'] as Record<string, unknown>)
              : {},
          );
        }
        return;
      }
      if (typeof message['method'] === 'string') {
        const params =
          typeof message['params'] === 'object' && message['params'] !== null
            ? (message['params'] as Record<string, unknown>)
            : {};
        const sessionId = typeof message['sessionId'] === 'string' ? message['sessionId'] : undefined;
        for (const listener of this.#listeners) listener(message['method'], params, sessionId);
      }
    });
    const rejectPending = (reason: string): void => {
      for (const [id, pending] of this.#pending) {
        this.#pending.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new Error(reason));
      }
    };
    this.#socket.addEventListener('close', () => rejectPending('CDP websocket closed.'));
    this.#socket.addEventListener('error', () => rejectPending('CDP websocket errored.'));
  }

  onEvent(listener: CdpEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, CDP_CALL_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(
        JSON.stringify({ id, method, params, ...(sessionId !== undefined ? { sessionId } : {}) }),
      );
    });
  }

  close(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed.'));
    }
    this.#pending.clear();
    this.#listeners.clear();
    try {
      this.#socket.close();
    } catch {
      // Already closed.
    }
  }
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string): string | null {
  const pathEnv = process.env['PATH'] ?? '';
  const extensions = process.platform === 'win32' ? ['', '.exe'] : [''];
  for (const dir of pathEnv.split(process.platform === 'win32' ? ';' : ':')) {
    if (dir === '') continue;
    for (const ext of extensions) {
      const candidate = join(dir, `${name}${ext}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function newestCacheEntry(root: string, pattern: RegExp): string | null {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return null;
  }
  const matched = entries
    .map((name) => {
      const match = pattern.exec(name);
      return match === null ? null : { name, key: Number(match[1] ?? 0) };
    })
    .filter((entry): entry is { name: string; key: number } => entry !== null)
    .sort((a, b) => b.key - a.key);
  return matched[0]?.name ?? null;
}

function playwrightCandidates(): string[] {
  const roots: string[] = [
    process.env['PLAYWRIGHT_BROWSERS_PATH'],
    join(process.env['HOME'] ?? '', '.cache', 'ms-playwright'),
    join(process.env['LOCALAPPDATA'] ?? '', 'ms-playwright'),
  ].filter((root): root is string => root !== undefined && root !== '');
  const found: string[] = [];
  for (const root of roots) {
    // Headless shell first (the lightweight build, built for exactly this),
    // then full Chromium builds, newest revision first.
    for (const layout of [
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
    ]) {
      const entry = newestCacheEntry(root, layout.pattern);
      if (entry !== null) found.push(join(root, entry, ...layout.parts));
    }
  }
  return found.filter(isExecutableFile);
}

function puppeteerCandidates(): string[] {
  const root = join(process.env['HOME'] ?? '', '.cache', 'puppeteer', 'chrome');
  const entry = newestCacheEntry(root, /^linux-(\d+)\./);
  if (entry === null) return [];
  return [join(root, entry, 'chrome-linux64', 'chrome'), join(root, entry, 'chrome-linux', 'chrome')].filter(
    isExecutableFile,
  );
}

/**
 * Locate a Chromium-family executable: explicit setting / env override,
 * then PATH browsers, then Playwright/Puppeteer download caches (present on
 * any machine that has ever run browser automation), then fixed app paths.
 */
export function findBrowserExecutable(explicitPath?: string): string | null {
  const explicit =
    explicitPath?.trim() || process.env['DIRIJEN_VIRTUAL_BROWSER_EXECUTABLE'] || process.env['CHROME_PATH'];
  if (explicit) return isExecutableFile(explicit) ? explicit : null;
  for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'chrome']) {
    const found = findOnPath(name);
    if (found !== null) return found;
  }
  for (const candidate of playwrightCandidates()) return candidate;
  for (const candidate of puppeteerCandidates()) return candidate;
  for (const candidate of [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ]) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export interface LaunchedBrowser {
  readonly process: ChildProcess;
  readonly devToolsUrl: string;
  readonly userDataDir: string;
  readonly executablePath: string;
}

/**
 * Launch headless Chromium with a loopback-only DevTools port and wait for
 * its `DevTools listening on …` stderr line to learn the websocket URL.
 */
export async function launchBrowser(
  executablePath: string,
  viewport: BrowserViewport,
): Promise<LaunchedBrowser> {
  const userDataDir = await mkdtemp(join(tmpdir(), 'dirijen-virtual-browser-'));
  const isHeadlessShell =
    executablePath.includes('headless_shell') || executablePath.includes('chrome-headless-shell');
  const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const args = [
    ...(isHeadlessShell ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${viewport.width},${viewport.height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-sync',
    '--metrics-recording-only',
    '--password-store=basic',
    '--use-mock-keychain',
    '--mute-audio',
    '--hide-scrollbars',
    ...(runningAsRoot || process.env['DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX'] === '1' ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const proc = spawn(executablePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const timeoutMs = 30_000;
  const devToolsPortPath = join(userDataDir, 'DevToolsActivePort');
  return await new Promise<LaunchedBrowser>((resolve, reject) => {
    let buffer = '';
    let settled = false;
    let poll: ReturnType<typeof setInterval> | null = null;
    const cleanup = (): void => {
      clearTimeout(timer);
      if (poll !== null) clearInterval(poll);
      proc.off('error', onError);
      proc.off('exit', onExit);
    };
    const succeed = (devToolsUrl: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ process: proc, devToolsUrl, userDataDir, executablePath });
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const readPortFile = (): string | null => {
      try {
        const [port = '', wsPath = ''] = readFileSync(devToolsPortPath, 'utf8').split(/\r?\n/);
        const trimmedPort = port.trim();
        const trimmedPath = wsPath.trim();
        if (/^\d+$/.test(trimmedPort) && trimmedPath.startsWith('/')) {
          return `ws://127.0.0.1:${trimmedPort}${trimmedPath}`;
        }
      } catch {
        // File is created lazily once DevTools is listening.
      }
      return null;
    };
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      fail(
        new Error(
          `Chromium did not report a DevTools endpoint within ${timeoutMs / 1000}s. ${bufferTail(buffer)}`,
        ),
      );
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer = `${buffer}${chunk.toString('utf8')}`.slice(-8192);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match?.[1] !== undefined) succeed(match[1]);
    };
    const onError = (error: Error): void => fail(error);
    const onExit = (code: number | null): void => {
      fail(new Error(`Chromium exited before DevTools started (code ${code}). ${bufferTail(buffer)}`));
    };
    proc.stderr?.on('data', onData);
    proc.stdout?.on('data', onData);
    proc.once('error', onError);
    proc.once('exit', onExit);
    poll = setInterval(() => {
      const devToolsUrl = readPortFile();
      if (devToolsUrl !== null) succeed(devToolsUrl);
    }, 50);
    const initialUrl = readPortFile();
    if (initialUrl !== null) succeed(initialUrl);
  });
}

function bufferTail(buffer: string): string {
  const lines = buffer
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-3);
  return lines.length > 0 ? `Last output: ${lines.join(' · ')}` : '';
}

export function browserMissingMessage(): string {
  return (
    'No Chromium-family browser was found on this host. Install Chromium ' +
    '(e.g. `npx playwright install chromium`) or set the plugin\u2019s ' +
    '"Executable path" setting / DIRIJEN_VIRTUAL_BROWSER_EXECUTABLE to a ' +
    'chrome/chromium binary.'
  );
}
