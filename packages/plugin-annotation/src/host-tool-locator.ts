/**
 * Injectable host tool discovery shared by plugins that locate external
 * binaries (`chromium`, `adb`, `scrcpy`) through capability-gated host ports.
 *
 * Plugins supply data-driven OS candidate tables; this module owns PATH /
 * PATHEXT expansion, executable/readable checks, cache directory scanning, and
 * environment precedence so tests can inject a fake env/fs without touching the
 * real host.
 */

export interface HostToolEnv {
  readonly platform: string;
  readonly pathDelimiter: string;
  get(name: string): string | undefined;
  homedir(): string;
}

export interface HostToolFs {
  readdir(path: string): Promise<readonly string[]>;
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
  dirname(path: string): string;
  isAbsolute(path: string): boolean;
  isExecutable(path: string): Promise<boolean>;
  isReadable(path: string): Promise<boolean>;
}

export interface HostToolLocatorOptions {
  readonly fs: HostToolFs;
  readonly env: HostToolEnv;
}

export interface HostToolSearchOptions {
  /** Candidate executable names on PATH, checked in order. */
  readonly names: readonly string[];
  /** Optional extra executable suffix table (defaults to PATHEXT on win32). */
  readonly extensions?: readonly string[] | undefined;
}

/** Data-driven candidate table keyed by Node/Bun `process.platform` values. */
export type PlatformCandidateTable = Readonly<Record<string, readonly string[]>>;

/** Read a platform-specific candidate list, falling back to `fallbackPlatform`. */
export function platformCandidates(
  table: PlatformCandidateTable,
  platform: string,
  fallbackPlatform = 'linux',
): readonly string[] {
  return table[platform] ?? table[fallbackPlatform] ?? [];
}

export class HostToolLocator {
  readonly fs: HostToolFs;
  readonly env: HostToolEnv;

  constructor(options: HostToolLocatorOptions) {
    this.fs = options.fs;
    this.env = options.env;
  }

  get platform(): string {
    return this.env.platform;
  }

  /** Trimmed non-empty environment value. */
  envValue(name: string): string | undefined {
    const raw = this.env.get(name);
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }

  /** Executable suffixes to probe on PATH (`PATHEXT` on Windows, plain names elsewhere). */
  pathExtensions(): readonly string[] {
    if (this.platform !== 'win32') return [''];
    const raw = this.envValue('PATHEXT');
    const parts = (raw ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part !== '');
    return ['', ...new Set(parts)];
  }

  /** First executable path in `candidates`, or `null`. */
  async findExecutable(candidates: readonly string[]): Promise<string | null> {
    for (const candidate of candidates) {
      if (candidate.trim() === '') continue;
      if (await this.fs.isExecutable(candidate)) return candidate;
    }
    return null;
  }

  /** First readable path in `candidates`, or `null`. */
  async findReadable(candidates: readonly string[]): Promise<string | null> {
    for (const candidate of candidates) {
      if (candidate.trim() === '') continue;
      if (await this.fs.isReadable(candidate)) return candidate;
    }
    return null;
  }

  /** Resolve one configured executable/directory name on PATH, honoring absolute/relative paths. */
  async findExecutableOrOnPath(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (trimmed === '') return null;
    if (this.fs.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
      const candidate = this.fs.resolve(trimmed);
      return (await this.fs.isExecutable(candidate)) ? candidate : null;
    }
    return this.findOnPath({ names: [trimmed] });
  }

  /** Scan PATH for the first executable matching `names` (with platform extensions). */
  async findOnPath(options: HostToolSearchOptions): Promise<string | null> {
    const pathEnv = this.envValue('PATH') ?? '';
    if (pathEnv === '') return null;
    const extensions = options.extensions ?? this.pathExtensions();
    const directories = pathEnv
      .split(this.env.pathDelimiter)
      .map((directory) => directory.trim())
      .filter((directory) => directory !== '');
    for (const name of options.names) {
      const trimmed = name.trim();
      if (trimmed === '') continue;
      for (const directory of directories) {
        for (const extension of extensions) {
          const candidate = this.fs.join(directory, `${trimmed}${extension}`);
          if (await this.fs.isExecutable(candidate)) return candidate;
        }
      }
    }
    return null;
  }

  /**
   * Newest direct child directory matching `pattern` (numeric capture group 1),
   * or `null` when the root is absent/unreadable or has no match.
   */
  async newestCacheEntry(root: string, pattern: RegExp): Promise<string | null> {
    let entries: readonly string[];
    try {
      entries = await this.fs.readdir(root);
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
}

export function createHostToolLocator(options: HostToolLocatorOptions): HostToolLocator {
  return new HostToolLocator(options);
}
