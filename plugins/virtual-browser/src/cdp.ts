/**
 * Minimal Chrome DevTools Protocol client: enough to drive one headless
 * Chromium page (navigate, screencast, input, history) over a WebSocket,
 * plus discovery/launch of a local Chromium-family executable. All OS IO runs
 * through the injected capability-gated host ports so sessions are testable
 * without real browsers, processes, sockets, or timers.
 */
import type {
  PluginChildProcess,
  PluginHostPorts,
  PluginNetworkPort,
  PluginScheduledTask,
  PluginSchedulerPort,
  PluginWebSocket,
} from '@dirijen/web-sdk/server';
import { BROWSER_ENV_KEYS, locateBrowserExecutable } from './host-tools.ts';
import type { BrowserViewport } from './shared.ts';

export type CdpEventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

interface PendingCall {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: PluginScheduledTask;
}

export const CDP_CALL_TIMEOUT_MS = 30_000;
export const CDP_CONNECT_TIMEOUT_MS = 15_000;
export const BROWSER_LAUNCH_TIMEOUT_MS = 30_000;
export const BROWSER_LAUNCH_POLL_MS = 50;

export class CdpClient {
  readonly #pending = new Map<number, PendingCall>();
  readonly #listeners = new Set<CdpEventListener>();
  readonly #disposers: Array<() => void> = [];
  #nextId = 1;

  readonly #socket: PluginWebSocket;
  readonly #scheduler: PluginSchedulerPort;

  constructor(socket: PluginWebSocket, scheduler: PluginSchedulerPort) {
    this.#socket = socket;
    this.#scheduler = scheduler;
  }

  static async connect(
    net: PluginNetworkPort,
    scheduler: PluginSchedulerPort,
    url: string,
  ): Promise<CdpClient> {
    const socket = await net.connectWebSocket(url, { timeoutMs: CDP_CONNECT_TIMEOUT_MS });
    return new CdpClient(socket, scheduler);
  }

  /** Wire message handling after construction (socket is already open). */
  attach(): void {
    this.#disposers.push(
      this.#socket.onMessage((raw) => {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }
        if (typeof message['id'] === 'number') {
          const pending = this.#pending.get(message['id']);
          if (pending === undefined) return;
          this.#pending.delete(message['id']);
          pending.timer.cancel();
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
      }),
    );
    const rejectPending = (reason: string): void => {
      for (const [id, pending] of this.#pending) {
        this.#pending.delete(id);
        pending.timer.cancel();
        pending.reject(new Error(reason));
      }
    };
    this.#disposers.push(this.#socket.onClose(() => rejectPending('CDP websocket closed.')));
    this.#disposers.push(this.#socket.onError(() => rejectPending('CDP websocket errored.')));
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
      const timer = this.#scheduler.setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, CDP_CALL_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#socket.send(
          JSON.stringify({ id, method, params, ...(sessionId !== undefined ? { sessionId } : {}) }),
        );
      } catch (error) {
        this.#pending.delete(id);
        timer.cancel();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): void {
    for (const pending of this.#pending.values()) {
      pending.timer.cancel();
      pending.reject(new Error('CDP connection closed.'));
    }
    this.#pending.clear();
    this.#listeners.clear();
    for (const dispose of this.#disposers.splice(0)) dispose();
    this.#socket.close();
  }
}

/**
 * Locate a Chromium-family executable using the injectable host env/fs ports.
 * OS candidate tables live in `host-tools.ts`.
 */
export async function findBrowserExecutable(
  explicitPath: string | undefined,
  host: Pick<PluginHostPorts, 'fs' | 'env'>,
): Promise<string | null> {
  return locateBrowserExecutable(explicitPath, host);
}

export interface LaunchedBrowser {
  readonly process: PluginChildProcess;
  readonly devToolsUrl: string;
  readonly userDataDir: string;
  readonly executablePath: string;
}

/**
 * Launch headless Chromium with a loopback-only DevTools port and wait for
 * its `DevTools listening on …` stderr line to learn the websocket URL.
 */
export async function launchBrowser(
  host: PluginHostPorts,
  executablePath: string,
  viewport: BrowserViewport,
): Promise<LaunchedBrowser> {
  const userDataDir = await host.fs.mkdtemp('dirijen-virtual-browser-');
  const isHeadlessShell =
    executablePath.includes('headless_shell') || executablePath.includes('chrome-headless-shell');
  const runningAsRoot = host.env.isRoot();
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
    ...(runningAsRoot || host.env.get(BROWSER_ENV_KEYS.noSandbox) === '1' ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const proc = host.process.spawn(executablePath, args, { windowsHide: true });
  const timeoutMs = BROWSER_LAUNCH_TIMEOUT_MS;
  const devToolsPortPath = host.fs.join(userDataDir, 'DevToolsActivePort');
  return await new Promise<LaunchedBrowser>((resolve, reject) => {
    let buffer = '';
    let settled = false;
    let poll: PluginScheduledTask | null = null;
    const unsubscribers: Array<() => void> = [];
    const cleanup = (): void => {
      timer.cancel();
      poll?.cancel();
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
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
    const readPortFile = async (): Promise<string | null> => {
      try {
        const [port = '', wsPath = ''] = (await host.fs.readTextFile(devToolsPortPath)).split(/\r?\n/);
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
    const tryReadPortFile = async (): Promise<void> => {
      const devToolsUrl = await readPortFile();
      if (devToolsUrl !== null) succeed(devToolsUrl);
    };
    const timer = host.scheduler.setTimeout(() => {
      proc.kill('SIGKILL');
      fail(
        new Error(
          `Chromium did not report a DevTools endpoint within ${timeoutMs / 1000}s. ${bufferTail(buffer)}`,
        ),
      );
    }, timeoutMs);
    const onData = (chunk: Uint8Array): void => {
      buffer = `${buffer}${new TextDecoder().decode(chunk)}`.slice(-8192);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match?.[1] !== undefined) succeed(match[1]);
    };
    const onError = (error: Error): void => fail(error);
    const onExit = (code: number | null): void => {
      fail(new Error(`Chromium exited before DevTools started (code ${code}). ${bufferTail(buffer)}`));
    };
    unsubscribers.push(proc.onStderr(onData));
    unsubscribers.push(proc.onStdout(onData));
    unsubscribers.push(proc.onError(onError));
    unsubscribers.push(proc.onExit(onExit));
    poll = host.scheduler.setInterval(() => {
      void tryReadPortFile();
    }, BROWSER_LAUNCH_POLL_MS);
    void tryReadPortFile();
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
