import * as path from 'node:path';
import type {
  PluginChildProcess,
  PluginClockPort,
  PluginHostEnvPort,
  PluginHostFileStat,
  PluginHostFsPort,
  PluginHostPorts,
  PluginIdGenerator,
  PluginLoopbackListener,
  PluginNetworkPort,
  PluginNetworkSocket,
  PluginProcessPort,
  PluginProcessSpawnOptions,
  PluginScheduledTask,
  PluginSchedulerPort,
  PluginWebSocket,
} from '@dirijen/web-sdk/server';

interface FakeTimer {
  callback: () => void;
  at: number;
  intervalMs: number | null;
  cancelled: boolean;
}

interface FakeSleep {
  resolve: () => void;
  reject: (error: unknown) => void;
  at: number;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
}

export class FakeScheduler implements PluginSchedulerPort {
  now = 0;
  #nextId = 1;
  readonly #timers = new Map<number, FakeTimer>();
  readonly #sleeps = new Map<number, FakeSleep>();
  readonly scheduledDelays: number[] = [];

  setTimeout(callback: () => void, delayMs: number): PluginScheduledTask {
    const id = this.#nextId++;
    const delay = Math.max(0, delayMs);
    this.scheduledDelays.push(delay);
    this.#timers.set(id, { callback, at: this.now + delay, intervalMs: null, cancelled: false });
    return {
      cancel: () => this.#cancelTimer(id),
      unref: () => {},
    };
  }

  setInterval(callback: () => void, intervalMs: number): PluginScheduledTask {
    const id = this.#nextId++;
    const interval = Math.max(1, intervalMs);
    this.#timers.set(id, { callback, at: this.now + interval, intervalMs: interval, cancelled: false });
    return {
      cancel: () => this.#cancelTimer(id),
      unref: () => {},
    };
  }

  sleep(delayMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(signal.reason);
        return;
      }
      const id = this.#nextId++;
      const entry: FakeSleep = {
        resolve,
        reject,
        at: this.now + Math.max(0, delayMs),
        signal,
        onAbort: undefined,
      };
      if (signal !== undefined) {
        entry.onAbort = () => {
          this.#sleeps.delete(id);
          reject(signal.reason);
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.#sleeps.set(id, entry);
    });
  }

  #cancelTimer(id: number): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) {
      timer.cancelled = true;
      this.#timers.delete(id);
    }
  }

  get pendingTimers(): number {
    return [...this.#timers.values()].filter((timer) => !timer.cancelled).length;
  }

  get pendingSleeps(): number {
    return this.#sleeps.size;
  }

  /** Advance fake time, firing due timeouts/intervals/sleeps in chronological order. */
  advance(ms: number): void {
    const target = this.now + Math.max(0, ms);
    for (;;) {
      let nextAt = Number.POSITIVE_INFINITY;
      for (const timer of this.#timers.values()) {
        if (!timer.cancelled && timer.at <= target && timer.at < nextAt) nextAt = timer.at;
      }
      for (const sleep of this.#sleeps.values()) {
        if (sleep.at <= target && sleep.at < nextAt) nextAt = sleep.at;
      }
      if (!Number.isFinite(nextAt)) break;
      this.now = Math.max(this.now, nextAt);
      for (const [id, timer] of [...this.#timers.entries()]) {
        if (timer.cancelled || timer.at > this.now) continue;
        if (timer.intervalMs === null) {
          this.#timers.delete(id);
          timer.cancelled = true;
        } else {
          timer.at += timer.intervalMs;
        }
        timer.callback();
      }
      for (const [id, sleep] of [...this.#sleeps.entries()]) {
        if (sleep.at > this.now) continue;
        this.#sleeps.delete(id);
        if (sleep.signal !== undefined && sleep.onAbort !== undefined) {
          sleep.signal.removeEventListener('abort', sleep.onAbort);
        }
        sleep.resolve();
      }
    }
    this.now = target;
  }
}

export class FakeFs implements PluginHostFsPort {
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Set<string>(['/']);
  readonly executables = new Set<string>();
  readonly readable = new Set<string>();
  readonly removed: string[] = [];
  #tempCounter = 0;

  addDir(dir: string): void {
    this.dirs.add(dir);
  }

  addFile(file: string, content: string | Uint8Array, options?: { executable?: boolean; readable?: boolean }): void {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    this.files.set(file, bytes);
    if (options?.executable === true) this.executables.add(file);
    if (options?.readable !== false) this.readable.add(file);
  }

  async readFile(file: string): Promise<Uint8Array> {
    const value = this.files.get(file);
    if (value === undefined) throw new Error(`ENOENT: ${file}`);
    return value;
  }

  async readTextFile(file: string, encoding: 'utf8' | 'latin1' = 'utf8'): Promise<string> {
    const bytes = await this.readFile(file);
    if (encoding === 'latin1') return [...bytes].map((byte) => String.fromCharCode(byte)).join('');
    return new TextDecoder().decode(bytes);
  }

  async readdir(dir: string): Promise<readonly string[]> {
    if (!this.dirs.has(dir) && ![...this.files.keys()].some((file) => this.dirname(file) === dir)) {
      throw new Error(`ENOENT: ${dir}`);
    }
    const names = new Set<string>();
    for (const file of this.files.keys()) {
      if (this.dirname(file) === dir) names.add(this.basename(file));
    }
    for (const entry of this.dirs) {
      if (entry !== dir && this.dirname(entry) === dir) names.add(this.basename(entry));
    }
    return [...names].sort();
  }

  async stat(file: string): Promise<PluginHostFileStat | null> {
    const value = this.files.get(file);
    if (value !== undefined) return { isFile: true, isDirectory: false, size: value.length };
    if (this.dirs.has(file)) return { isFile: false, isDirectory: true, size: 0 };
    const hasChild = [...this.files.keys()].some((entry) => entry.startsWith(`${file}/`)) ||
      [...this.dirs].some((entry) => entry !== file && entry.startsWith(`${file}/`));
    if (hasChild) return { isFile: false, isDirectory: true, size: 0 };
    return null;
  }

  async isReadable(file: string): Promise<boolean> {
    return this.files.has(file) && this.readable.has(file);
  }

  async isExecutable(file: string): Promise<boolean> {
    return this.files.has(file) && this.executables.has(file);
  }

  async mkdtemp(prefix: string): Promise<string> {
    this.#tempCounter += 1;
    const dir = `/tmp/${prefix}${this.#tempCounter}`;
    this.dirs.add(dir);
    return dir;
  }

  async remove(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    this.removed.push(target);
    for (const key of [...this.files.keys()]) {
      if (key === target || (options?.recursive === true && key.startsWith(`${target}/`))) {
        this.files.delete(key);
        this.executables.delete(key);
        this.readable.delete(key);
      }
    }
    for (const key of [...this.dirs]) {
      if (key === target || (options?.recursive === true && key.startsWith(`${target}/`))) {
        this.dirs.delete(key);
      }
    }
  }

  join(...parts: string[]): string {
    return path.posix.join(...parts);
  }

  resolve(...parts: string[]): string {
    return path.posix.resolve(...parts);
  }

  dirname(file: string): string {
    return path.posix.dirname(file);
  }

  basename(file: string): string {
    return path.posix.basename(file);
  }

  isAbsolute(file: string): boolean {
    return path.posix.isAbsolute(file);
  }
}

export class FakeEnv implements PluginHostEnvPort {
  platform = 'linux';
  pathDelimiter = ':';
  readonly vars = new Map<string, string>();
  home = '/home/tester';
  tempDir = '/tmp';
  root = false;

  get(name: string): string | undefined {
    return this.vars.get(name);
  }

  homedir(): string {
    return this.home;
  }

  tmpdir(): string {
    return this.tempDir;
  }

  isRoot(): boolean {
    return this.root;
  }
}

export class FakeChildProcess implements PluginChildProcess {
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly killed: string[] = [];
  readonly #stdout = new Set<(chunk: Uint8Array) => void>();
  readonly #stderr = new Set<(chunk: Uint8Array) => void>();
  readonly #exit = new Set<(code: number | null, signal: string | null) => void>();
  readonly #error = new Set<(error: Error) => void>();

  emitStdout(data: string | Uint8Array): void {
    this.#emit(this.#stdout, typeof data === 'string' ? new TextEncoder().encode(data) : data);
  }

  emitStderr(data: string | Uint8Array): void {
    this.#emit(this.#stderr, typeof data === 'string' ? new TextEncoder().encode(data) : data);
  }

  emitExit(code: number | null, signal: string | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    for (const listener of [...this.#exit]) listener(code, signal);
    this.#exit.clear();
  }

  emitError(error: Error): void {
    for (const listener of [...this.#error]) listener(error);
  }

  #emit<T>(set: Set<(value: T) => void>, value: T): void {
    for (const listener of [...set]) listener(value);
  }

  onStdout(listener: (chunk: Uint8Array) => void): () => void {
    this.#stdout.add(listener);
    return () => this.#stdout.delete(listener);
  }

  onStderr(listener: (chunk: Uint8Array) => void): () => void {
    this.#stderr.add(listener);
    return () => this.#stderr.delete(listener);
  }

  onExit(listener: (code: number | null, signal: string | null) => void): () => void {
    this.#exit.add(listener);
    return () => this.#exit.delete(listener);
  }

  onError(listener: (error: Error) => void): () => void {
    this.#error.add(listener);
    return () => this.#error.delete(listener);
  }

  kill(signal = 'SIGTERM'): void {
    this.killed.push(signal);
    this.emitExit(null, signal);
  }

  get listenerCount(): number {
    return this.#stdout.size + this.#stderr.size + this.#exit.size + this.#error.size;
  }
}

export class FakeProcessPort implements PluginProcessPort {
  readonly spawned: Array<{
    readonly command: string;
    readonly args: readonly string[];
    readonly options: PluginProcessSpawnOptions | undefined;
    readonly child: FakeChildProcess;
  }> = [];
  handler: (
    command: string,
    args: readonly string[],
    options: PluginProcessSpawnOptions | undefined,
  ) => FakeChildProcess;

  constructor(
    handler?: (
      command: string,
      args: readonly string[],
      options: PluginProcessSpawnOptions | undefined,
    ) => FakeChildProcess,
  ) {
    this.handler = handler ?? (() => new FakeChildProcess());
  }

  spawn(
    command: string,
    args: readonly string[],
    options?: PluginProcessSpawnOptions,
  ): PluginChildProcess {
    const child = this.handler(command, [...args], options);
    this.spawned.push({ command, args: [...args], options, child });
    return child;
  }
}

export class FakeWebSocket implements PluginWebSocket {
  readonly sent: string[] = [];
  closed = false;
  onSend: ((message: Record<string, unknown>, socket: FakeWebSocket) => void) | undefined;
  readonly #messages = new Set<(data: string) => void>();
  readonly #errors = new Set<(error: Error) => void>();
  readonly #closes = new Set<() => void>();

  send(data: string): void {
    this.sent.push(data);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(data) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    this.onSend?.(parsed, this);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of [...this.#closes]) listener();
  }

  receiveMessage(data: string | Record<string, unknown>): void {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    for (const listener of [...this.#messages]) listener(text);
  }

  emitError(): void {
    for (const listener of [...this.#errors]) listener(new Error('fake websocket error'));
  }

  onMessage(listener: (data: string) => void): () => void {
    this.#messages.add(listener);
    return () => this.#messages.delete(listener);
  }

  onError(listener: (error: Error) => void): () => void {
    this.#errors.add(listener);
    return () => this.#errors.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.#closes.add(listener);
    return () => this.#closes.delete(listener);
  }
}

export class FakeNetworkSocket implements PluginNetworkSocket {
  destroyed = false;
  noDelay = false;
  readonly writes: Uint8Array[] = [];
  readonly #data = new Set<(chunk: Uint8Array) => void>();
  readonly #pendingData: Uint8Array[] = [];
  readonly #close = new Set<() => void>();
  readonly #error = new Set<(error: Error) => void>();

  setNoDelay(enabled: boolean): void {
    this.noDelay = enabled;
  }

  write(data: Uint8Array): void {
    this.writes.push(new Uint8Array(data));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const listener of [...this.#close]) listener();
  }

  pushData(data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (this.#data.size === 0) {
      this.#pendingData.push(bytes);
      return;
    }
    for (const listener of [...this.#data]) listener(bytes);
  }

  emitError(error: Error): void {
    for (const listener of [...this.#error]) listener(error);
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.#data.add(listener);
    for (const chunk of this.#pendingData.splice(0)) listener(chunk);
    return () => this.#data.delete(listener);
  }

  onClose(listener: () => void): () => void {
    this.#close.add(listener);
    return () => this.#close.delete(listener);
  }

  onError(listener: (error: Error) => void): () => void {
    this.#error.add(listener);
    return () => this.#error.delete(listener);
  }
}

export class FakeLoopbackListener implements PluginLoopbackListener {
  readonly port: number;
  closed = false;
  #onConnection: ((socket: PluginNetworkSocket) => void) | undefined;
  readonly #errors = new Set<(error: Error) => void>();

  constructor(port = 45678) {
    this.port = port;
  }

  setOnConnection(listener: (socket: PluginNetworkSocket) => void): void {
    this.#onConnection = listener;
  }

  connect(socket: PluginNetworkSocket): void {
    this.#onConnection?.(socket);
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  onError(listener: (error: Error) => void): () => void {
    this.#errors.add(listener);
    return () => this.#errors.delete(listener);
  }

  emitError(error: Error): void {
    for (const listener of [...this.#errors]) listener(error);
  }
}

export class FakeNetworkPort implements PluginNetworkPort {
  readonly webSockets: FakeWebSocket[] = [];
  readonly listeners: FakeLoopbackListener[] = [];
  readonly connectedUrls: string[] = [];
  nextWebSocket: (url: string) => FakeWebSocket = () => new FakeWebSocket();
  nextListenerPort = 45678;

  async connectWebSocket(url: string): Promise<PluginWebSocket> {
    this.connectedUrls.push(url);
    const socket = this.nextWebSocket(url);
    this.webSockets.push(socket);
    return socket;
  }

  async listenLoopback(
    onConnection: (socket: PluginNetworkSocket) => void,
  ): Promise<PluginLoopbackListener> {
    const listener = new FakeLoopbackListener(this.nextListenerPort);
    this.nextListenerPort += 1;
    listener.setOnConnection(onConnection);
    this.listeners.push(listener);
    return listener;
  }
}

export class FakeHost implements PluginHostPorts {
  readonly scheduler = new FakeScheduler();
  readonly fs = new FakeFs();
  readonly process = new FakeProcessPort();
  readonly net = new FakeNetworkPort();
  readonly env = new FakeEnv();
  readonly clock: PluginClockPort;
  readonly ids: PluginIdGenerator;
  #idCounter = 0;
  readonly generatedIds: string[] = [];
  readonly randomByteLengths: number[] = [];

  constructor() {
    this.clock = { now: () => this.scheduler.now };
    this.ids = {
      next: (prefix) => {
        this.#idCounter += 1;
        const id = `${prefix === undefined || prefix === '' ? 'id' : prefix}-${this.#idCounter}`;
        this.generatedIds.push(id);
        return id;
      },
      randomBytes: (length) => {
        this.randomByteLengths.push(length);
        const bytes = new Uint8Array(length);
        for (let index = 0; index < length; index += 1) bytes[index] = index + 1;
        return bytes;
      },
    };
  }
}

export function createFakeHost(): FakeHost {
  return new FakeHost();
}
