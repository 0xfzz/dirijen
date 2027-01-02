/**
 * Minimal zero-dependency Chrome DevTools Protocol (CDP) driver for real browser
 * E2E tests against a booted `@dirijen/web` server.
 *
 * Uses Node 22's built-in `WebSocket` and locally installed Chromium/Chrome
 * binaries (including Playwright's cached headless shell when present).
 */
import assert from 'node:assert/strict';
import { type ChildProcessByStdio, execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

function firstExisting(paths: string[]): string | null {
  for (const candidate of paths) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Locate an installed Chromium / Chrome binary without downloading anything. */
export function findChromiumBinary(): string | null {
  const fromEnv = [process.env['CHROME_PATH'], process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']].filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
  const envHit = firstExisting(fromEnv);
  if (envHit !== null) return envHit;

  for (const cmd of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    try {
      const resolved = execFileSync('which', [cmd], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (resolved !== '' && existsSync(resolved)) return resolved;
    } catch {
      // Binary not on PATH; continue scanning.
    }
  }

  const msPlaywright = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(msPlaywright)) {
    const entries = readdirSync(msPlaywright).sort().reverse();
    const candidates: string[] = [];
    for (const entry of entries) {
      if (entry.startsWith('chromium_headless_shell-')) {
        candidates.push(join(msPlaywright, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
        candidates.push(join(msPlaywright, entry, 'chrome-linux', 'headless_shell'));
      } else if (entry.startsWith('chromium-')) {
        candidates.push(join(msPlaywright, entry, 'chrome-linux64', 'chrome'));
        candidates.push(join(msPlaywright, entry, 'chrome-linux', 'chrome'));
      }
    }
    const cacheHit = firstExisting(candidates);
    if (cacheHit !== null) return cacheHit;
  }

  return null;
}

/**
 * The browser a test should drive, or `null` after marking the test skipped.
 * With `DIRIJEN_REQUIRE_E2E=1` (set in CI) a missing browser fails the test.
 */
export function requireChromium(t: { skip(message?: string): void }): string | null {
  const binary = findChromiumBinary();
  if (binary !== null) return binary;
  if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
    assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
  }
  t.skip('No Chromium binary installed locally');
  return null;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

export class BrowserPage {
  private readonly ws: WebSocket;
  private readonly proc: ChildProcessByStdio<null, Readable, Readable>;
  private readonly profileDir: string;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  private readonly eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  readonly errors: string[] = [];

  private constructor(
    ws: WebSocket,
    proc: ChildProcessByStdio<null, Readable, Readable>,
    profileDir: string,
  ) {
    this.ws = ws;
    this.proc = proc;
    this.profileDir = profileDir;

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage;
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry === undefined) return;
        this.pending.delete(msg.id);
        if (msg.error !== undefined) {
          entry.reject(new Error(msg.error.message ?? 'CDP error'));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.['exceptionDetails'] as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        const text = details?.exception?.description ?? details?.text ?? 'Uncaught page exception';
        this.errors.push(text);
      }
      if (msg.method !== undefined) {
        const listeners = this.eventListeners.get(msg.method);
        if (listeners !== undefined) {
          const params = msg.params ?? {};
          for (const listener of [...listeners]) listener(params);
        }
      }
    });
  }

  static async launch(executablePath: string, viewport = { width: 1280, height: 840 }): Promise<BrowserPage> {
    const profileDir = await mkdtemp(join(tmpdir(), 'dirijen-web-cdp-'));
    const proc = spawn(
      executablePath,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const wsBrowserUrl = await new Promise<string>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for headless Chromium DevTools URL. Output:\n${buffer}`));
      }, 20_000);

      const onData = (chunk: Buffer): void => {
        buffer += chunk.toString('utf8');
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buffer);
        if (match?.[1] !== undefined) {
          clearTimeout(timer);
          proc.stderr.off('data', onData);
          resolve(match[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Headless Chromium exited early (${String(code)}). Output:\n${buffer}`));
      });
    });

    const parsed = new URL(wsBrowserUrl);
    const httpBase = `http://${parsed.host}`;
    let pageWsUrl: string | undefined;
    for (let attempt = 0; attempt < 25; attempt++) {
      const res = await fetch(`${httpBase}/json/list`);
      const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
      const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl !== undefined);
      if (target?.webSocketDebuggerUrl !== undefined) {
        pageWsUrl = target.webSocketDebuggerUrl;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    if (pageWsUrl === undefined) {
      proc.kill('SIGKILL');
      await rm(profileDir, { recursive: true, force: true });
      throw new Error('Could not find a page target on headless Chromium.');
    }

    const ws = new WebSocket(pageWsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('Failed to open CDP WebSocket')), { once: true });
    });

    const page = new BrowserPage(ws, proc, profileDir);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    return page;
  }

  /** Subscribe to a CDP event (e.g. `Network.requestWillBeSent`). Returns an unsubscribe function. */
  on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
    let set = this.eventListeners.get(method);
    if (set === undefined) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const details = res['exceptionDetails'] as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (details !== undefined) {
      throw new Error(details.exception?.description ?? details.text ?? 'Page evaluation threw');
    }
    const result = res['result'] as { value?: T } | undefined;
    return result?.value as T;
  }

  async goto(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.waitFor(
      () =>
        this.evaluate<boolean>(
          `document.readyState === 'complete' && document.querySelector('#root')?.childElementCount > 0`,
        ),
      { timeoutMs: 20_000, label: `app shell mount at ${url}` },
    );
  }

  async waitFor<T>(
    check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
    opts: { timeoutMs?: number; label?: string } = {},
  ): Promise<T> {
    const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
    let lastError: unknown;
    while (Date.now() < deadline) {
      if (this.errors.length > 0) {
        throw new Error(
          `Uncaught browser error while waiting (${opts.label ?? 'condition'}):\n${this.errors.join('\n')}`,
        );
      }
      try {
        const result = await check();
        if (result !== null && result !== undefined && result !== false) return result;
      } catch (err) {
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    const suffix = lastError instanceof Error ? ` (last error: ${lastError.message})` : '';
    throw new Error(`Timed out waiting for ${opts.label ?? 'condition'}${suffix}`);
  }

  /**
   * The UI animates dialogs/popovers/menus into place (Radix overlays use a
   * 180ms enter animation), so a box measured on an early frame moves before
   * the synthetic mouse click/hover lands — clicking or hovering mid-animation
   * at stale coordinates misses the trigger entirely. "Settled" means:
   *  - inside an open overlay (menu/popover/select/dialog/sheet), no finite
   *    geometry animation is running on an ancestor AND two consecutive polls
   *    agree within 2px;
   *  - everywhere else, two consecutive polls agree within 2px (regular app
   *    chrome has entrance animations like the sidebar disclosure that do not
   *    affect hit-testing and must not delay clicks or pollute timed benches).
   */
  private async measureStable(
    expression: string,
    label: string,
    timeoutMs: number,
  ): Promise<{ x: number; y: number }> {
    const probe = `(() => {
      const p = (${expression});
      if (!p) return null;
      let animating = false;
      const overlaySelector = '[role="menu"],[data-slot="dropdown-menu-content"],[data-slot="dropdown-menu-sub-content"],[data-slot="popover-content"],[data-slot="select-content"],[role="dialog"],[data-slot="dialog"],[data-slot="sheet"]';
      const geometryProps = new Set([
        'transform', 'translate', 'scale', 'rotate', 'perspective',
        'top', 'left', 'right', 'bottom', 'inset', 'width', 'height',
        'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
      ]);
      const affectsGeometry = (a) => {
        const frames = a.effect?.getKeyframes?.() ?? [];
        for (const frame of frames) {
          for (const key of Object.keys(frame)) {
            if (geometryProps.has(key)) return true;
          }
        }
        return false;
      };
      const consider = (el) => {
        for (let n = el; n instanceof Element; n = n.parentElement) {
          for (const a of n.getAnimations()) {
            if (a.playState !== 'running') continue;
            const iterations = a.effect?.getTiming?.().iterations;
            if (iterations === Infinity) continue;
            if (affectsGeometry(a)) animating = true;
          }
        }
      };
      // If the target is still off-screen mid-animation, elementFromPoint is
      // null — so check the open overlay elements themselves as well as the
      // hit element. (Sheets slide in from off-screen; a null hit must not
      // skip the in-flight transform wait.)
      const hit = document.elementFromPoint(p.x, p.y);
      if (hit instanceof Element) consider(hit);
      for (const overlay of document.querySelectorAll(overlaySelector)) consider(overlay);
      return { x: p.x, y: p.y, animating };
    })()`;
    let previous: { x: number; y: number } | null = null;
    let streakStart: number | null = null;
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    // Tight poll (4ms) instead of waitFor's 30ms: every bench scenario that
    // times a click would otherwise carry ~30-40ms of harness settle latency
    // in the measured "open ms" metric.
    while (Date.now() < deadline) {
      if (this.errors.length > 0) {
        throw new Error(
          `Uncaught browser error while waiting (${label} to settle):\n${this.errors.join('\n')}`,
        );
      }
      try {
        const probed = await this.evaluate<{ x: number; y: number; animating: boolean } | null>(probe);
        if (probed === null) {
          previous = null;
          streakStart = null;
        } else {
          const current = { x: probed.x, y: probed.y };
          const now = Date.now();
          const stableFromPrevious =
            previous !== null &&
            Math.abs(current.x - previous.x) <= 2 &&
            Math.abs(current.y - previous.y) <= 2;
          if (!probed.animating && stableFromPrevious) return current;
          if (stableFromPrevious) {
            streakStart ??= now;
            if (now - streakStart >= 600) return current;
          } else {
            streakStart = null;
          }
          previous = current;
        }
      } catch (err) {
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 4));
    }
    const suffix = lastError instanceof Error ? ` (last error: ${lastError.message})` : '';
    throw new Error(`Timed out waiting for ${label} to settle${suffix}`);
  }

  private async clickStable(expression: string, label: string, timeoutMs: number): Promise<void> {
    const box = await this.measureStable(expression, label, timeoutMs);
    await this.mouseClick(box.x, box.y);
  }

  private selectorPointExpression(selector: string): string {
    return `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!(el instanceof HTMLElement) || el.disabled) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`;
  }

  async clickSelector(selector: string, timeoutMs = 20_000): Promise<void> {
    await this.clickStable(
      this.selectorPointExpression(selector),
      `clickable selector ${selector}`,
      timeoutMs,
    );
  }

  /** Hover (mouseMoved only) the settled element — e.g. Radix sub-triggers, which open on hover dwell, not click. */
  async hoverSelector(selector: string, timeoutMs = 20_000): Promise<void> {
    const box = await this.measureStable(
      this.selectorPointExpression(selector),
      `hoverable selector ${selector}`,
      timeoutMs,
    );
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  }

  /** Click the settled element inside `rootSelector` whose text contains `text` (menu items are divs, not buttons). */
  async clickTextInScope(rootSelector: string, text: string, timeoutMs = 20_000): Promise<void> {
    await this.clickStable(
      `(() => {
        const root = document.querySelector(${JSON.stringify(rootSelector)});
        if (!root) return null;
        const wanted = ${JSON.stringify(text)};
        const items = root.querySelectorAll('[data-slot="dropdown-menu-item"]');
        for (const el of items) {
          if (!(el instanceof HTMLElement) || !(el.textContent ?? '').includes(wanted)) continue;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return null;
      })()`,
      `item "${text}" in ${rootSelector}`,
      timeoutMs,
    );
  }

  async clickButtonByText(
    text: string,
    opts: { rootSelector?: string; exact?: boolean; timeoutMs?: number } = {},
  ): Promise<void> {
    const rootExpr =
      opts.rootSelector === undefined
        ? 'document'
        : `document.querySelector(${JSON.stringify(opts.rootSelector)})`;
    const exact = opts.exact ?? false;
    await this.clickStable(
      `(() => {
        const root = ${rootExpr};
        if (!root) return null;
        const target = ${JSON.stringify(text)};
        for (const el of root.querySelectorAll('button')) {
          if (!(el instanceof HTMLButtonElement) || el.disabled) continue;
          const content = (el.innerText || el.textContent || '').trim();
          const match = ${exact ? 'content === target' : 'content.includes(target)'};
          if (!match) continue;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return null;
      })()`,
      `button matching "${text}"`,
      opts.timeoutMs ?? 20_000,
    );
  }

  /** A finger tap: touch events, unlike `clickSelector`'s mouse. */
  async tapSelector(selector: string): Promise<void> {
    const point = await this.evaluate<{ x: number; y: number }>(
      `(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`,
    );
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  /** Opens the side panel the way the layout offers it: a header button, or ⋯ on a phone. */
  async openSidePanel(): Promise<void> {
    const button = 'button[aria-label="Show inspector"]';
    await this.waitFor(
      () =>
        this.evaluate<boolean>(
          `document.querySelector('${button}, [data-ui="conversation-actions-trigger"]') !== null`,
        ),
      { label: 'A side panel control becomes available' },
    );
    if (await this.evaluate<boolean>(`document.querySelector('${button}') !== null`)) {
      await this.clickSelector(button);
      return;
    }
    await this.clickSelector('[data-ui="conversation-actions-trigger"]');
    await this.clickSelector('[data-ui="conversation-side-panel"]');
  }

  async ensureInspectorOpen(): Promise<void> {
    await this.waitFor(
      () =>
        this.evaluate<boolean>(
          `document.querySelector('button[aria-label="Show inspector"], [data-ui="conversation-actions-trigger"]') !== null ||
           document.querySelector('[aria-label="Inspector"]') !== null`,
        ),
      { label: 'Inspector trigger or panel becomes available' },
    );
    const needsOpen = await this.evaluate<boolean>(
      `document.querySelector('[aria-label="Inspector"]') === null`,
    );
    if (needsOpen) await this.openSidePanel();
    // A sheet can expose its tab DOM before its entrance transition has
    // finished moving. Only tap its controls after the root is stable.
    await this.waitFor(
      () =>
        this.evaluate<boolean>(
          `(() => {
             const sheet = document.querySelector('dialog[data-slot="sheet"][open]:has([aria-label="Inspector"])');
             return sheet === null || sheet.getAnimations().every((animation) => animation.playState === 'finished');
           })()`,
        ),
      { label: 'Inspector sheet entrance animation finishes' },
    );
  }

  async fillSelector(selector: string, value: string, timeoutMs = 20_000): Promise<void> {
    await this.clickSelector(selector, timeoutMs);
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.focus();
        el.select();
      } else if (el instanceof HTMLElement && el.isContentEditable) {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    })()`);
    // Select all and insert/replace via CDP so React's controlled input fires real browser events.
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
    if (value !== '') {
      await this.send('Input.insertText', { text: value });
    }
  }

  async pressKey(key: string): Promise<void> {
    const keyCode = key === 'Enter' ? 13 : key === 'Escape' ? 27 : 0;
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
  }

  private async mouseClick(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }

  async close(): Promise<void> {
    try {
      this.ws.close();
    } catch {
      // Ignore already-closed websocket.
    }
    this.proc.kill('SIGKILL');
    await new Promise<void>((resolve) => {
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) {
        resolve();
        return;
      }
      this.proc.once('exit', () => resolve());
      setTimeout(resolve, 1_000);
    });
    await rm(this.profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => {},
    );
  }
}
