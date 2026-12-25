/**
 * Narrow platform ports for `@dirijen/web-sdk/dev` tooling.
 *
 * The default adapters under `src/dev/` are the only place dev tooling touches
 * Bun/Node process, filesystem watch, module resolution, Tailwind spawn, timers
 * or the host reload HTTP call. Callers and tests can inject fakes instead.
 */

export interface DevLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface TimerPort {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ModuleLoaderPort {
  resolve(specifier: string, from: string): string;
  load(specifier: string, from: string): unknown;
}

export interface FileWatcherHandle {
  close(): void;
}

export interface FileWatcherPort {
  /** Watch a source directory; returns `null` when it does not exist. */
  watch(directory: string, onChange: () => void): FileWatcherHandle | null;
}

export interface HostReloadRequest {
  readonly serverUrl: string;
  readonly pluginId: string;
}

export interface HostReloadPort {
  /** Notify a running Dirijen host that a plugin's artifacts changed. */
  reload(request: HostReloadRequest): Promise<void>;
}

export interface CompilePluginStylesInput {
  readonly root: string;
  readonly clientEntry: string;
  readonly stylesEntry: string;
  readonly hasClient: boolean;
  readonly hasStylesFile: boolean;
  readonly rawStyles: string;
}

export interface StyleCompilerPort {
  /** Compile Tailwind/custom plugin CSS, returning null when nothing should be emitted. */
  compile(input: CompilePluginStylesInput): Promise<string | null>;
}
