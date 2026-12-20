/**
 * One shared, lazily-launched headless Chromium session: process + CDP page
 * + latest screencast frame. The browser costs nothing while stopped (no
 * process), starts on first open, and auto-stops after an idle window, so
 * "lightweight" is the steady state rather than a mode.
 */
import { rm } from '@dirijen/platform/fs';
import { errorMessage } from '@dirijen/web-sdk';
import {
  browserMissingMessage,
  CdpClient,
  findBrowserExecutable,
  type LaunchedBrowser,
  launchBrowser,
} from './cdp.ts';
import {
  type BrowserFrameResponse,
  type BrowserInputEvent,
  type BrowserScreenshotResponse,
  type BrowserState,
  type BrowserStatus,
  clampViewport,
} from './shared.ts';

interface LatestFrame {
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
  readonly capturedAt: number;
}

interface FrameWaiter {
  readonly afterSeq: number;
  readonly resolve: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly onAbort?: () => void;
  readonly signal?: AbortSignal;
}

interface KeyChord {
  readonly key: string;
  readonly code?: string;
  readonly windowsVirtualKeyCode?: number;
  readonly text?: string;
}

const NAMED_KEYS: Readonly<Record<string, KeyChord>> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
};

function keyChordFor(key: string): KeyChord {
  const named = NAMED_KEYS[key];
  if (named !== undefined) return named;
  if (/^F(\d{1,2})$/.test(key)) {
    const num = Number(key.slice(1));
    if (num >= 1 && num <= 12) return { key, code: key, windowsVirtualKeyCode: 111 + num };
  }
  if (key.length === 1) {
    const isLetter = /[a-zA-Z]/.test(key);
    const isDigit = /[0-9]/.test(key);
    return {
      key,
      text: key,
      ...(isLetter
        ? { code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }
        : isDigit
          ? { code: `Digit${key}`, windowsVirtualKeyCode: key.charCodeAt(0) }
          : {}),
    };
  }
  return { key };
}

function modifierBitmask(event: {
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}): number {
  return (
    (event.alt === true ? 1 : 0) |
    (event.control === true ? 2 : 0) |
    (event.meta === true ? 4 : 0) |
    (event.shift === true ? 8 : 0)
  );
}

export interface BrowserOpenOptions {
  readonly executablePath?: string;
  readonly url: string;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly idleMinutes: number;
}

export class VirtualBrowserSession {
  #launched: LaunchedBrowser | null = null;
  #cdp: CdpClient | null = null;
  #pageSessionId: string | null = null;
  #startPromise: Promise<void> | null = null;
  #state: BrowserState = 'stopped';
  #url = 'about:blank';
  #title = '';
  #loading = false;
  #lastError: string | null = null;
  #viewport = clampViewport(1280, 800);
  #canGoBack = false;
  #canGoForward = false;
  /** Monotonic token: only the newest history read may apply its snapshot. */
  #historySeq = 0;
  #frameSeq = 0;
  #latestFrame: LatestFrame | null = null;
  #waiters = new Set<FrameWaiter>();
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #idleMinutes = 10;
  #screencastActive = false;
  #lastTitleRefreshAt = 0;
  #documentRequests = new Set<string>();

  private readonly log?: (message: string) => void;

  constructor(log?: (message: string) => void) {
    if (log !== undefined) this.log = log;
  }

  getStatus(): BrowserStatus {
    return {
      state: this.#state,
      url: this.#url,
      title: this.#title,
      loading: this.#loading,
      canGoBack: this.#canGoBack,
      canGoForward: this.#canGoForward,
      viewport: this.#viewport,
      browserPath: this.#launched?.executablePath ?? null,
      error: this.#lastError,
    };
  }

  /** Start (or reuse) the browser and navigate when a URL is given. */
  async open(options: BrowserOpenOptions): Promise<BrowserStatus> {
    this.#idleMinutes = options.idleMinutes;
    this.#viewport = clampViewport(options.viewportWidth, options.viewportHeight);
    if (this.#state === 'running') {
      await this.#applyViewport();
      if (options.url !== '' && options.url !== this.#url) await this.navigate(options.url);
      this.#touch();
      return this.getStatus();
    }
    if (this.#startPromise !== null) {
      await this.#startPromise;
      if (options.url !== '' && options.url !== this.#url) await this.navigate(options.url);
      this.#touch();
      return this.getStatus();
    }
    this.#startPromise = this.#start(options).finally(() => {
      this.#startPromise = null;
    });
    await this.#startPromise;
    this.#touch();
    return this.getStatus();
  }

  async navigate(url: string): Promise<BrowserStatus> {
    this.#requirePage();
    const result = await this.#page('Page.navigate', { url });
    const errorText = typeof result['errorText'] === 'string' ? result['errorText'] : '';
    if (errorText !== '' && !errorText.toLowerCase().includes('net::err_')) {
      throw new Error(`Navigation failed: ${errorText}`);
    }
    this.#url = url;
    this.#title = '';
    this.#loading = true;
    this.#lastError = null;
    this.#touch();
    void this.#refreshHistory();
    return this.getStatus();
  }

  async reload(): Promise<BrowserStatus> {
    this.#requirePage();
    await this.#page('Page.reload', { ignoreCache: true });
    this.#loading = true;
    this.#touch();
    return this.getStatus();
  }

  async back(): Promise<BrowserStatus> {
    return this.#travel(-1);
  }

  async forward(): Promise<BrowserStatus> {
    return this.#travel(1);
  }

  async setViewport(width: number, height: number): Promise<BrowserStatus> {
    this.#viewport = clampViewport(width, height);
    if (this.#state === 'running') await this.#applyViewport();
    this.#touch();
    return this.getStatus();
  }

  /** Capture the currently rendered page as a lossless PNG for annotation. */
  async captureScreenshot(): Promise<BrowserScreenshotResponse> {
    this.#requirePage();
    await this.#refreshTitle();
    const result = await this.#page('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    });
    const pngBase64 = typeof result['data'] === 'string' ? result['data'] : '';
    if (pngBase64 === '') throw new Error('Chromium returned an empty screenshot.');
    this.#touch();
    return {
      pngBase64,
      width: this.#viewport.width,
      height: this.#viewport.height,
      url: this.#url,
      title: this.#title,
      capturedAt: Date.now(),
    };
  }

  async applyInput(event: BrowserInputEvent): Promise<void> {
    this.#requirePage();
    this.#touch();
    switch (event.type) {
      case 'mouse': {
        await this.#page('Input.dispatchMouseEvent', {
          type:
            event.action === 'move'
              ? 'mouseMoved'
              : event.action === 'down'
                ? 'mousePressed'
                : 'mouseReleased',
          x: this.#clampX(event.x),
          y: this.#clampY(event.y),
          button: event.button ?? 'left',
          clickCount: event.clickCount ?? 1,
        });
        return;
      }
      case 'wheel': {
        await this.#page('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: this.#clampX(event.x),
          y: this.#clampY(event.y),
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        });
        return;
      }
      case 'key': {
        const chord = keyChordFor(event.key);
        const modifiers = modifierBitmask(event);
        const base = {
          key: chord.key,
          ...(chord.code !== undefined ? { code: chord.code } : {}),
          ...(chord.windowsVirtualKeyCode !== undefined
            ? { windowsVirtualKeyCode: chord.windowsVirtualKeyCode }
            : {}),
          ...(modifiers !== 0 ? { modifiers } : {}),
        };
        // One keyDown carrying `text` (for printable keys) plus keyUp —
        // sending an additional `char` event would insert the character twice.
        await this.#page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          ...base,
          ...(chord.text !== undefined ? { text: chord.text, unmodifiedText: chord.text } : {}),
        });
        await this.#page('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        return;
      }
      case 'text': {
        if (event.text !== '') await this.#page('Input.insertText', { text: event.text });
        return;
      }
    }
  }

  /**
   * Long-poll for the next screencast frame after `afterSeq`. Resolves with
   * the frame (or the current status with `dataBase64: null` on timeout /
   * disconnect) when a newer frame lands, the timeout elapses, the client
   * aborts, or the browser stops.
   */
  async waitForFrame(
    afterSeq: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BrowserFrameResponse> {
    this.#touch();
    const frameResponse = (dataBase64: string | null): BrowserFrameResponse => ({
      ...this.getStatus(),
      seq: this.#frameSeq,
      dataBase64,
      frameWidth: this.#latestFrame?.width ?? this.#viewport.width,
      frameHeight: this.#latestFrame?.height ?? this.#viewport.height,
      capturedAt: this.#latestFrame?.capturedAt ?? 0,
    });
    if (signal?.aborted === true) return frameResponse(null);
    if (this.#latestFrame !== null && this.#frameSeq > afterSeq) {
      await this.#refreshTitleThrottled(1000);
      return frameResponse(this.#latestFrame.dataBase64);
    }
    if (this.#state !== 'running') return frameResponse(null);
    await new Promise<void>((resolve) => {
      const waiter: FrameWaiter = {
        afterSeq,
        resolve,
        timer: setTimeout(
          () => {
            this.#waiters.delete(waiter);
            resolve();
          },
          Math.max(0, timeoutMs),
        ),
        ...(signal !== undefined
          ? {
              signal,
              onAbort: () => {
                clearTimeout(waiter.timer);
                this.#waiters.delete(waiter);
                resolve();
              },
            }
          : {}),
      };
      const onAbort = waiter.onAbort;
      if (signal !== undefined && onAbort !== undefined)
        signal.addEventListener('abort', onAbort, { once: true });
      this.#waiters.add(waiter);
    });
    if (this.#latestFrame !== null && this.#frameSeq > afterSeq) {
      await this.#refreshTitleThrottled(1000);
      return frameResponse(this.#latestFrame?.dataBase64 ?? null);
    }
    return frameResponse(null);
  }

  async stop(): Promise<BrowserStatus> {
    if (this.#startPromise !== null) await this.#startPromise.catch(() => undefined);
    const launched = this.#launched;
    const cdp = this.#cdp;
    this.#launched = null;
    this.#cdp = null;
    this.#pageSessionId = null;
    this.#state = 'stopped';
    this.#url = 'about:blank';
    this.#title = '';
    this.#loading = false;
    this.#canGoBack = false;
    this.#canGoForward = false;
    this.#latestFrame = null;
    this.#screencastActive = false;
    this.#clearIdleTimer();
    this.#releaseWaiters();
    // Closing the socket terminates the page session (and its screencast);
    // there is no separate clean-stop step worth awaiting here.
    cdp?.close();
    if (launched !== null) {
      const proc = launched.process;
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGTERM');
        setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
        }, 2000).unref?.();
      }
      await rm(launched.userDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return this.getStatus();
  }

  async #start(options: BrowserOpenOptions): Promise<void> {
    const executablePath = findBrowserExecutable(options.executablePath);
    if (executablePath === null) {
      this.#state = 'error';
      this.#lastError = browserMissingMessage();
      throw new Error(this.#lastError);
    }
    this.#state = 'starting';
    this.#lastError = null;
    let launched: LaunchedBrowser | null = null;
    try {
      launched = await launchBrowser(executablePath, this.#viewport);
      this.#launched = launched;
      const cdp = await CdpClient.connect(launched.devToolsUrl);
      cdp.attach();
      this.#cdp = cdp;
      launched.process.once('exit', () => {
        if (this.#launched === launched) {
          this.#launched = null;
          this.#cdp = null;
          this.#pageSessionId = null;
          this.#state = 'stopped';
          this.#loading = false;
          this.#latestFrame = null;
          this.#screencastActive = false;
          this.#clearIdleTimer();
          this.#releaseWaiters();
          void rm(launched?.userDataDir ?? '', { recursive: true, force: true }).catch(() => undefined);
        }
      });
      const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const targetId = typeof target['targetId'] === 'string' ? target['targetId'] : '';
      if (targetId === '') throw new Error('Chromium did not return a target id.');
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const sessionId = typeof attached['sessionId'] === 'string' ? attached['sessionId'] : '';
      if (sessionId === '') throw new Error('Chromium did not return a page session id.');
      this.#pageSessionId = sessionId;
      // A freshly created target is not the active page, and headless
      // Chromium refuses Page.startScreencast ("Not attached to an active
      // page") until it is activated.
      await cdp.send('Target.activateTarget', { targetId }).catch(() => undefined);

      cdp.onEvent((method, params, eventSessionId) => {
        if (eventSessionId !== undefined && eventSessionId !== this.#pageSessionId) return;
        this.#handlePageEvent(method, params);
      });

      await this.#page('Page.enable', {});
      await this.#page('Runtime.enable', {});
      await this.#page('Network.enable', {});
      await this.#applyViewport();
      this.#state = 'running';
      await this.#startScreencast();
      const initialUrl = options.url !== '' ? options.url : 'about:blank';
      if (initialUrl !== 'about:blank') {
        this.#url = initialUrl;
        this.#loading = true;
        const result = await this.#page('Page.navigate', { url: initialUrl });
        const errorText = typeof result['errorText'] === 'string' ? result['errorText'] : '';
        if (errorText !== '' && !errorText.toLowerCase().includes('net::err_')) {
          // A failed first navigation (dev server not up yet) still leaves a
          // running browser showing Chromium's error page; surface the error
          // in status instead of failing the whole open.
          this.#lastError = `Could not load ${initialUrl} — ${errorText}`;
        }
      }
      this.log?.(`virtual browser started (${executablePath}) at ${this.#url}`);
    } catch (error) {
      const message = errorMessage(error);
      this.#state = 'error';
      this.#lastError = message;
      this.#screencastActive = false;
      this.#cdp?.close();
      this.#cdp = null;
      this.#pageSessionId = null;
      if (launched !== null) {
        this.#launched = null;
        launched.process.kill('SIGKILL');
        await rm(launched.userDataDir, { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  #handlePageEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'Page.screencastFrame': {
        const data = typeof params['data'] === 'string' ? params['data'] : '';
        const metadata =
          typeof params['metadata'] === 'object' && params['metadata'] !== null
            ? (params['metadata'] as Record<string, unknown>)
            : {};
        const frameSessionId = typeof params['sessionId'] === 'number' ? params['sessionId'] : undefined;
        if (data !== '') {
          this.#latestFrame = {
            dataBase64: data,
            width:
              typeof metadata['deviceWidth'] === 'number' ? metadata['deviceWidth'] : this.#viewport.width,
            height:
              typeof metadata['deviceHeight'] === 'number' ? metadata['deviceHeight'] : this.#viewport.height,
            capturedAt: Date.now(),
          };
          this.#frameSeq += 1;
        }
        if (frameSessionId !== undefined) {
          void this.#page('Page.screencastFrameAck', { sessionId: frameSessionId }).catch(() => undefined);
        }
        this.#releaseWaiters();
        // Title has no change event (SPA navigations and scripts mutate it
        // freely), so poll it cheaply off the frame stream, throttled.
        const now = Date.now();
        if (now - this.#lastTitleRefreshAt > 2000) {
          this.#lastTitleRefreshAt = now;
          void this.#refreshTitle();
        }
        return;
      }
      case 'Page.frameNavigated': {
        const frame =
          typeof params['frame'] === 'object' && params['frame'] !== null
            ? (params['frame'] as Record<string, unknown>)
            : null;
        if (frame !== null && frame['parentId'] === undefined && typeof frame['url'] === 'string') {
          this.#url = frame['url'];
          // BFCache restores do not emit Page.loadEventFired; keeping loading
          // true here would leave the UI stuck and the title stale.
          const navigationType = typeof params['type'] === 'string' ? params['type'] : '';
          if (navigationType === 'BackForwardCacheRestore') {
            this.#loading = false;
            void this.#refreshTitle();
          } else {
            this.#loading = true;
          }
          void this.#refreshHistory();
        }
        return;
      }
      case 'Page.frameStoppedLoading': {
        this.#loading = false;
        void this.#refreshTitle();
        void this.#refreshHistory();
        // Screencast can refuse to start while the first page is still
        // loading; retry once a complete page exists.
        if (!this.#screencastActive && this.#state === 'running') void this.#startScreencast();
        return;
      }
      case 'Page.loadEventFired': {
        this.#loading = false;
        void this.#refreshTitle();
        void this.#refreshHistory();
        // Screencast can refuse to start while the first page is still
        // loading; retry once a complete page exists.
        if (!this.#screencastActive && this.#state === 'running') void this.#startScreencast();
        return;
      }
      case 'Network.requestWillBeSent': {
        if (params['type'] === 'Document' && typeof params['requestId'] === 'string') {
          this.#documentRequests.add(params['requestId']);
        }
        return;
      }
      case 'Network.loadingFailed': {
        const requestId = typeof params['requestId'] === 'string' ? params['requestId'] : '';
        if (this.#documentRequests.delete(requestId)) {
          this.#loading = false;
          const errorText =
            typeof params['errorText'] === 'string' ? params['errorText'] : 'navigation failed';
          this.#lastError = `Could not load ${this.#url} — ${errorText}`;
        }
        return;
      }
      case 'Network.loadingFinished': {
        if (typeof params['requestId'] === 'string') this.#documentRequests.delete(params['requestId']);
        return;
      }
      default:
        return;
    }
  }

  async #refreshTitleThrottled(minIntervalMs: number): Promise<void> {
    if (this.#state !== 'running') return;
    const now = Date.now();
    if (now - this.#lastTitleRefreshAt < minIntervalMs) return;
    this.#lastTitleRefreshAt = now;
    await this.#refreshTitle();
  }

  async #refreshTitle(): Promise<void> {
    this.#lastTitleRefreshAt = Date.now();
    try {
      const result = await this.#page('Runtime.evaluate', {
        expression: 'document.title',
        returnByValue: true,
      });
      const value =
        typeof result['result'] === 'object' && result['result'] !== null
          ? (result['result'] as Record<string, unknown>)['value']
          : undefined;
      if (typeof value === 'string') this.#title = value;
    } catch {
      // Page may be navigating again; the next load event refreshes.
    }
  }

  #applyHistorySnapshot(result: Record<string, unknown>): void {
    const currentIndex = typeof result['currentIndex'] === 'number' ? result['currentIndex'] : 0;
    const entries = Array.isArray(result['entries']) ? result['entries'] : [];
    this.#canGoBack = currentIndex > 0;
    this.#canGoForward = currentIndex < entries.length - 1;
    const current = entries[currentIndex] as Record<string, unknown> | undefined;
    if (current !== undefined && typeof current['url'] === 'string') this.#url = current['url'];
  }

  async #refreshHistory(): Promise<void> {
    if (this.#state !== 'running') return;
    const seq = ++this.#historySeq;
    // Headless Chromium can transiently reject Page.getNavigationHistory
    // with "Not attached to an active page" around target/history commits
    // (observed under a saturated test host). Retry briefly; the seq guard
    // still ensures only the newest-started read may publish its snapshot.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const result = await this.#page('Page.getNavigationHistory', {});
        if (seq !== this.#historySeq) return;
        this.#applyHistorySnapshot(result);
        return;
      } catch {
        if (seq !== this.#historySeq || this.#state !== 'running') return;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }

  async #travel(delta: number): Promise<BrowserStatus> {
    this.#requirePage();
    const result = await this.#page('Page.getNavigationHistory', {});
    const currentIndex = typeof result['currentIndex'] === 'number' ? result['currentIndex'] : 0;
    const entries = Array.isArray(result['entries']) ? result['entries'] : [];
    const targetIndex = currentIndex + delta;
    const target = entries[targetIndex] as Record<string, unknown> | undefined;
    let commitSnapshot: Record<string, unknown> | null = null;
    if (target !== undefined && typeof target['id'] === 'number') {
      await this.#page('Page.navigateToHistoryEntry', { entryId: target['id'] });
      // The history commit is asynchronous in Chromium: Poll (bounded)
      // until CDP reports the target index, so the status returned to the
      // caller is not a stale pre-navigation snapshot under load. Under a
      // saturated test host (many Chromium instances) the commit can take
      // over a second, so allow a generous 5 s ceiling.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const history = await this.#page('Page.getNavigationHistory', {}).catch(() => null);
        if (history !== null) {
          if (history['currentIndex'] === targetIndex) {
            commitSnapshot = history;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    this.#touch();
    // Apply the authoritative committed snapshot first so a transient CDP
    // error in the confirmatory refresh cannot leave stale navigation flags.
    if (commitSnapshot !== null) this.#applyHistorySnapshot(commitSnapshot);
    await this.#refreshHistory();
    return this.getStatus();
  }

  async #applyViewport(): Promise<void> {
    if (this.#cdp === null || this.#pageSessionId === null) return;
    await this.#page('Emulation.setDeviceMetricsOverride', {
      width: this.#viewport.width,
      height: this.#viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    if (this.#state === 'running') await this.#startScreencast();
  }

  async #startScreencast(): Promise<void> {
    try {
      await this.#page('Page.startScreencast', {
        format: 'jpeg',
        quality: 75,
        maxWidth: this.#viewport.width,
        maxHeight: this.#viewport.height,
        everyNthFrame: 1,
      });
      this.#screencastActive = true;
    } catch (error) {
      // Keep #screencastActive as-is: a failed (re)start during a viewport
      // change leaves the previous screencast running, and a failed first
      // start is retried on the next Page.loadEventFired.
      this.log?.(`screencast start deferred: ${errorMessage(error)}`);
    }
  }

  #page(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.#cdp === null || this.#pageSessionId === null) {
      return Promise.reject(new Error('Virtual browser is not running.'));
    }
    return this.#cdp.send(method, params, this.#pageSessionId);
  }

  #requirePage(): void {
    if (this.#cdp === null || this.#pageSessionId === null || this.#state !== 'running') {
      throw new Error('Virtual browser is not running. Open it first.');
    }
  }

  #clampX(x: number): number {
    return Math.min(this.#viewport.width - 1, Math.max(0, Math.round(x)));
  }

  #clampY(y: number): number {
    return Math.min(this.#viewport.height - 1, Math.max(0, Math.round(y)));
  }

  #releaseWaiters(): void {
    for (const waiter of [...this.#waiters]) {
      if (this.#frameSeq > waiter.afterSeq || this.#state !== 'running') {
        clearTimeout(waiter.timer);
        if (waiter.signal !== undefined && waiter.onAbort !== undefined) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        this.#waiters.delete(waiter);
        waiter.resolve();
      }
    }
  }

  #touch(): void {
    this.#clearIdleTimer();
    if (this.#idleMinutes <= 0) return;
    const timer = setTimeout(() => {
      void this.stop().catch(() => undefined);
    }, this.#idleMinutes * 60_000);
    timer.unref?.();
    this.#idleTimer = timer;
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer !== null) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }
}
