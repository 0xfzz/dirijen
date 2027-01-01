/**
 * One shared, lazily-launched headless Chromium session: process + CDP page
 * + latest screencast frame. The browser costs nothing while stopped (no
 * process), starts on first open, and auto-stops after an idle window, so
 * "lightweight" is the steady state rather than a mode.
 */
import { DEFAULT_PLUGIN_IDLE_MINUTES, IdleController } from '@dirijen/plugin-annotation/server';
import { errorMessage, isRecord } from '@dirijen/web-sdk';
import type { PluginHostPorts, PluginScheduledTask } from '@dirijen/web-sdk/server';
import {
  browserMissingMessage,
  CdpClient,
  findBrowserExecutable,
  type LaunchedBrowser,
  launchBrowser,
} from './cdp.ts';
import { applyBrowserInput } from './input-specs.ts';
import {
  type BrowserFrameResponse,
  type BrowserInputEvent,
  type BrowserScreenshotResponse,
  type BrowserState,
  type BrowserStatus,
  clampViewport,
  DEFAULT_VIEWPORT,
  validateNavigationUrl,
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
  readonly timer: PluginScheduledTask;
  readonly onAbort?: () => void;
  readonly signal?: AbortSignal;
}

function isProcessRunning(process: LaunchedBrowser['process']): boolean {
  return process.exitCode === null && process.signalCode === null;
}

/** Named browser timing/retry policy (ms) shared by server and client hooks. */
export const BROWSER_TIMING = {
  titleRefreshThrottleMs: 2_000,
  frameTitleRefreshMs: 1_000,
  historyRetryAttempts: 5,
  historyRetryDelayMs: 25,
  historyTravelPollAttempts: 200,
  historyTravelPollDelayMs: 25,
  stopSigkillGraceMs: 2_000,
} as const;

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
  #viewport = clampViewport(DEFAULT_VIEWPORT.width, DEFAULT_VIEWPORT.height);
  #canGoBack = false;
  #canGoForward = false;
  /** Monotonic token: only the newest history read may apply its snapshot. */
  #historySeq = 0;
  #frameSeq = 0;
  #latestFrame: LatestFrame | null = null;
  #waiters = new Set<FrameWaiter>();
  readonly #idle: IdleController;
  #screencastActive = false;
  #lastTitleRefreshAt = 0;
  #documentRequests = new Map<string, string | undefined>();
  #mainFrameId: string | null = null;
  readonly #subframeIds = new Set<string>();
  #generation = 0;
  readonly #ownedProfileCleanup = new WeakMap<LaunchedBrowser, Promise<void>>();

  readonly #host: PluginHostPorts;
  private readonly log?: (message: string) => void;

  constructor(host: PluginHostPorts, log?: (message: string) => void) {
    this.#host = host;
    this.#idle = new IdleController({
      scheduler: host.scheduler,
      idleMinutes: DEFAULT_PLUGIN_IDLE_MINUTES,
      onIdle: () => this.stop().catch(() => undefined),
    });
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
    this.#idle.configure(options.idleMinutes);
    this.#viewport = clampViewport(options.viewportWidth, options.viewportHeight);
    if (this.#state === 'running') {
      await this.#applyViewport();
      if (options.url !== '' && options.url !== this.#url) await this.navigate(options.url);
      this.#touch();
      return this.getStatus();
    }
    if (this.#startPromise !== null) {
      await this.#startPromise;
      if (this.getStatus().state !== 'running') return this.getStatus();
      if (options.url !== '' && options.url !== this.#url) await this.navigate(options.url);
      this.#touch();
      return this.getStatus();
    }
    this.#startPromise = this.#start(options, ++this.#generation).finally(() => {
      this.#startPromise = null;
    });
    await this.#startPromise;
    if (this.getStatus().state === 'running') this.#touch();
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
      capturedAt: this.#host.clock.now(),
    };
  }

  async applyInput(event: BrowserInputEvent): Promise<void> {
    this.#requirePage();
    this.#touch();
    await applyBrowserInput(event, {
      dispatchPage: (method, params) => this.#page(method, params),
      clampX: (x) => this.#clampX(x),
      clampY: (y) => this.#clampY(y),
    });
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
    const generation = this.#generation;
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
      await this.#refreshTitleThrottled(BROWSER_TIMING.frameTitleRefreshMs);
      return frameResponse(this.#latestFrame.dataBase64);
    }
    if (this.#state !== 'running') return frameResponse(null);
    await new Promise<void>((resolve) => {
      const waiter: FrameWaiter = {
        afterSeq,
        resolve,
        timer: this.#host.scheduler.setTimeout(
          () => {
            this.#settleWaiter(waiter);
          },
          Math.max(0, timeoutMs),
        ),
        ...(signal !== undefined
          ? {
              signal,
              onAbort: () => {
                this.#settleWaiter(waiter);
              },
            }
          : {}),
      };
      const onAbort = waiter.onAbort;
      if (signal !== undefined && onAbort !== undefined)
        signal.addEventListener('abort', onAbort, { once: true });
      this.#waiters.add(waiter);
    });
    if (generation !== this.#generation) return frameResponse(null);
    if (this.#latestFrame !== null && this.#frameSeq > afterSeq) {
      await this.#refreshTitleThrottled(BROWSER_TIMING.frameTitleRefreshMs);
      return frameResponse(this.#latestFrame?.dataBase64 ?? null);
    }
    return frameResponse(null);
  }

  async stop(): Promise<BrowserStatus> {
    this.#generation += 1;
    if (this.#startPromise !== null) await this.#startPromise.catch(() => undefined);
    const launched = this.#launched;
    const cdp = this.#cdp;
    this.#clearConnection();
    this.#url = 'about:blank';
    this.#title = '';
    this.#canGoBack = false;
    this.#canGoForward = false;
    this.#mainFrameId = null;
    cdp?.close();
    if (launched !== null) await this.#terminateBrowser(launched);
    return this.getStatus();
  }

  #clearConnection(): void {
    this.#launched = null;
    this.#cdp = null;
    this.#pageSessionId = null;
    this.#state = 'stopped';
    this.#loading = false;
    this.#latestFrame = null;
    this.#screencastActive = false;
    this.#subframeIds.clear();
    this.#documentRequests.clear();
    this.#idle.clear();
    this.#releaseWaiters();
  }

  async #waitForExit(process: LaunchedBrowser['process'], timeoutMs: number): Promise<boolean> {
    if (!isProcessRunning(process)) return true;
    const timeout = new AbortController();
    return new Promise<boolean>((resolve) => {
      const unsubscribe = process.onExit(() => {
        timeout.abort();
        resolve(true);
      });
      void this.#host.scheduler
        .sleep(timeoutMs, timeout.signal)
        .then(
          () => resolve(false),
          () => resolve(false),
        )
        .finally(unsubscribe);
    });
  }

  #removeOwnedProfile(launched: LaunchedBrowser): Promise<void> {
    let cleanup = this.#ownedProfileCleanup.get(launched);
    if (cleanup === undefined) {
      cleanup = this.#host.fs
        .remove(launched.userDataDir, { recursive: true, force: true })
        .catch(() => undefined);
      this.#ownedProfileCleanup.set(launched, cleanup);
    }
    return cleanup;
  }

  async #terminateBrowser(launched: LaunchedBrowser, force = false): Promise<void> {
    const proc = launched.process;
    if (isProcessRunning(proc)) {
      proc.kill(force ? 'SIGKILL' : 'SIGTERM');
      if (!(await this.#waitForExit(proc, BROWSER_TIMING.stopSigkillGraceMs)) && isProcessRunning(proc)) {
        proc.kill('SIGKILL');
        await this.#waitForExit(proc, BROWSER_TIMING.stopSigkillGraceMs);
      }
    }
    await this.#removeOwnedProfile(launched);
  }

  #assertGeneration(generation: number): void {
    if (generation !== this.#generation) throw new Error('Virtual browser startup was superseded.');
  }

  async #start(options: BrowserOpenOptions, generation: number): Promise<void> {
    const executablePath = await findBrowserExecutable(options.executablePath, this.#host);
    if (executablePath === null) {
      this.#state = 'error';
      this.#lastError = browserMissingMessage();
      throw new Error(this.#lastError);
    }
    this.#assertGeneration(generation);
    this.#state = 'starting';
    this.#lastError = null;
    let launched: LaunchedBrowser | null = null;
    try {
      launched = await launchBrowser(this.#host, executablePath, this.#viewport);
      const ownedLaunch: LaunchedBrowser = launched;
      this.#launched = ownedLaunch;
      const cdp = await CdpClient.connect(this.#host.net, this.#host.scheduler, ownedLaunch.devToolsUrl);
      cdp.attach();
      this.#cdp = cdp;
      ownedLaunch.process.onExit(() => {
        if (generation === this.#generation && this.#launched === ownedLaunch) {
          this.#clearConnection();
          void this.#removeOwnedProfile(ownedLaunch);
        }
      });
      const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const targetId = typeof target['targetId'] === 'string' ? target['targetId'] : '';
      if (targetId === '') throw new Error('Chromium did not return a target id.');
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const sessionId = typeof attached['sessionId'] === 'string' ? attached['sessionId'] : '';
      if (sessionId === '') throw new Error('Chromium did not return a page session id.');
      this.#pageSessionId = sessionId;
      // A new target must be activated before headless Chromium accepts
      // Page.startScreencast.
      await cdp.send('Target.activateTarget', { targetId }).catch(() => undefined);

      cdp.onEvent((method, params, eventSessionId) => {
        if (generation !== this.#generation) return;
        if (eventSessionId !== undefined && eventSessionId !== sessionId) return;
        this.#handlePageEvent(method, params, generation);
      });

      await this.#page('Page.enable', {});
      await this.#page('Runtime.enable', {});
      await this.#page('Network.enable', {});
      await this.#page('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
      await this.#applyViewport();
      this.#assertGeneration(generation);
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
      const obsolete = generation !== this.#generation;
      this.#cdp?.close();
      this.#clearConnection();
      if (!obsolete) {
        this.#state = 'error';
        this.#lastError = errorMessage(error);
      }
      if (launched !== null) await this.#terminateBrowser(launched, true);
      if (obsolete) return;
      throw error;
    }
  }

  #isSubframe(frameId: string | undefined): boolean {
    if (frameId === undefined) return false;
    return this.#subframeIds.has(frameId) || (this.#mainFrameId !== null && frameId !== this.#mainFrameId);
  }

  #finishPageLoad(): void {
    this.#loading = false;
    void this.#refreshTitle();
    void this.#refreshHistory();
    if (!this.#screencastActive && this.#state === 'running') void this.#startScreencast();
  }

  #handlePageEvent(method: string, params: Record<string, unknown>, generation: number): void {
    if (generation !== this.#generation) return;
    switch (method) {
      case 'Page.screencastFrame': {
        const data = typeof params['data'] === 'string' ? params['data'] : '';
        const metadata = isRecord(params['metadata']) ? params['metadata'] : {};
        const frameSessionId = typeof params['sessionId'] === 'number' ? params['sessionId'] : undefined;
        if (data !== '') {
          this.#latestFrame = {
            dataBase64: data,
            width:
              typeof metadata['deviceWidth'] === 'number' ? metadata['deviceWidth'] : this.#viewport.width,
            height:
              typeof metadata['deviceHeight'] === 'number' ? metadata['deviceHeight'] : this.#viewport.height,
            capturedAt: this.#host.clock.now(),
          };
          this.#frameSeq += 1;
        }
        if (frameSessionId !== undefined) {
          void this.#page('Page.screencastFrameAck', { sessionId: frameSessionId }).catch(() => undefined);
        }
        this.#releaseWaiters();
        // Title has no change event (SPA navigations and scripts mutate it
        // freely), so poll it cheaply off the frame stream, throttled.
        const now = this.#host.clock.now();
        if (now - this.#lastTitleRefreshAt > BROWSER_TIMING.titleRefreshThrottleMs) {
          this.#lastTitleRefreshAt = now;
          void this.#refreshTitle();
        }
        return;
      }
      case 'Page.frameNavigated': {
        const frame = isRecord(params['frame']) ? params['frame'] : null;
        if (frame !== null && frame['parentId'] === undefined && typeof frame['url'] === 'string') {
          if (typeof frame['id'] === 'string') this.#mainFrameId = frame['id'];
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
        } else if (frame !== null && typeof frame['id'] === 'string') {
          this.#subframeIds.add(frame['id']);
          for (const [requestId, frameId] of this.#documentRequests) {
            if (frameId === frame['id']) this.#documentRequests.delete(requestId);
          }
        }
        return;
      }
      case 'Page.frameStoppedLoading': {
        if (this.#isSubframe(typeof params['frameId'] === 'string' ? params['frameId'] : undefined)) return;
        this.#finishPageLoad();
        return;
      }
      case 'Page.loadEventFired': {
        this.#finishPageLoad();
        return;
      }
      case 'Fetch.requestPaused': {
        const requestId = typeof params['requestId'] === 'string' ? params['requestId'] : '';
        if (requestId === '') return;
        const request = isRecord(params['request']) ? params['request'] : {};
        const rawUrl = typeof request['url'] === 'string' ? request['url'] : '';
        const allowed = params['resourceType'] !== 'Document' || validateNavigationUrl(rawUrl).ok;
        const method = allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest';
        const callArgs = { requestId, ...(allowed ? {} : { errorReason: 'BlockedByClient' }) };
        void this.#page(method, callArgs).catch(() => undefined);
        return;
      }
      case 'Network.requestWillBeSent': {
        if (params['type'] === 'Document' && typeof params['requestId'] === 'string') {
          const frameId = typeof params['frameId'] === 'string' ? params['frameId'] : undefined;
          const isSubframe = this.#isSubframe(frameId);
          if (!isSubframe) this.#documentRequests.set(params['requestId'], frameId);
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
    const now = this.#host.clock.now();
    if (now - this.#lastTitleRefreshAt < minIntervalMs) return;
    this.#lastTitleRefreshAt = now;
    await this.#refreshTitle();
  }

  async #refreshTitle(): Promise<void> {
    this.#lastTitleRefreshAt = this.#host.clock.now();
    try {
      const result = await this.#page('Runtime.evaluate', {
        expression: 'document.title',
        returnByValue: true,
      });
      const value = isRecord(result['result']) ? result['result']['value'] : undefined;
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
    for (let attempt = 0; attempt < BROWSER_TIMING.historyRetryAttempts; attempt += 1) {
      try {
        const result = await this.#page('Page.getNavigationHistory', {});
        if (seq !== this.#historySeq) return;
        this.#applyHistorySnapshot(result);
        return;
      } catch {
        if (seq !== this.#historySeq || this.#state !== 'running') return;
        if (attempt < BROWSER_TIMING.historyRetryAttempts - 1) {
          await this.#host.scheduler.sleep(BROWSER_TIMING.historyRetryDelayMs);
        }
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
      for (let attempt = 0; attempt < BROWSER_TIMING.historyTravelPollAttempts; attempt += 1) {
        const history = await this.#page('Page.getNavigationHistory', {}).catch(() => null);
        if (history !== null) {
          if (history['currentIndex'] === targetIndex) {
            commitSnapshot = history;
            break;
          }
        }
        await this.#host.scheduler.sleep(BROWSER_TIMING.historyTravelPollDelayMs);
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

  #settleWaiter(waiter: FrameWaiter): void {
    if (!this.#waiters.delete(waiter)) return;
    waiter.timer.cancel();
    if (waiter.signal !== undefined && waiter.onAbort !== undefined) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
    }
    waiter.resolve();
  }

  #releaseWaiters(): void {
    for (const waiter of [...this.#waiters]) {
      if (this.#frameSeq > waiter.afterSeq || this.#state !== 'running') {
        this.#settleWaiter(waiter);
      }
    }
  }

  #touch(): void {
    this.#idle.touch();
  }
}
