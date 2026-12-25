/**
 * The canonical filesystem port — interfaces only.
 *
 * Every filesystem consumer (adapters, platform services, hosts) depends on
 * this one contract. Implementations live behind it: `@dirijen/platform` ships
 * the Node/Bun binding, tests pass an in-memory fake. No `node:*` imports and
 * no runtime behavior belong here.
 */

/** Text encodings accepted by the filesystem port. */
export type FileEncoding =
  | 'ascii'
  | 'utf8'
  | 'utf-8'
  | 'utf16le'
  | 'utf-16le'
  | 'ucs2'
  | 'ucs-2'
  | 'base64'
  | 'base64url'
  | 'latin1'
  | 'binary'
  | 'hex';

/** Structural stat result exposed by the filesystem port. */
export interface FileStat {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Structural directory entry returned by `readdir(path, { withFileTypes: true })`. */
export interface FileEntry {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface FileHandlePort {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ bytesRead: number }>;
  write(buffer: Uint8Array, offset?: number, length?: number): Promise<{ bytesWritten: number }>;
  writeFile(data: string | Uint8Array, options?: { encoding?: FileEncoding }): Promise<void>;
  stat(): Promise<FileStat>;
  close(): Promise<void>;
  sync(): Promise<void>;
}

export interface WriteFileOptions {
  readonly encoding?: FileEncoding;
  readonly mode?: number;
}

export interface MkdirOptions {
  readonly recursive?: boolean;
  readonly mode?: number;
}

export interface RmOptions {
  readonly recursive?: boolean;
  readonly force?: boolean;
}

export interface CpOptions {
  readonly recursive?: boolean;
}

/**
 * The single injectable filesystem port.
 *
 * The first group is the low-level OS surface (text and binary reads, writes,
 * directory listings, metadata, handles, sync existence checks). The second
 * group is the higher-level owner-only/atomic capability adapters use through
 * `AdapterCtx.fs` (`read`/`write`/`append`/`exists`/`list`/`size`/`readLines`/
 * `remove`/`createExclusive`/`chmodIfExists`).
 */
export interface FileSystem {
  readFile(path: string): Promise<Uint8Array>;
  readFile(path: string, encoding: FileEncoding): Promise<string>;
  writeFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void>;
  appendFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void>;
  readdir(path: string): Promise<string[]>;
  readdir(path: string, options: { readonly withFileTypes: true }): Promise<FileEntry[]>;
  stat(path: string): Promise<FileStat>;
  lstat(path: string): Promise<FileStat>;
  realpath(path: string): Promise<string>;
  mkdir(path: string, options?: MkdirOptions): Promise<void>;
  mkdtemp(prefix: string): Promise<string>;
  rename(oldPath: string, newPath: string): Promise<void>;
  cp(source: string, destination: string, options?: CpOptions): Promise<void>;
  rm(path: string, options?: RmOptions): Promise<void>;
  unlink(path: string): Promise<void>;
  open(path: string, flags?: string | number, mode?: number): Promise<FileHandlePort>;
  chmod(path: string, mode: number): Promise<void>;
  access(path: string, mode?: number): Promise<void>;
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: FileEncoding): string;

  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  append(path: string, data: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<string[]>;
  /** Size in bytes, or 0 when missing. */
  size(path: string): Promise<number>;
  /** Stream a file line by line, without loading it whole. */
  readLines(path: string): AsyncIterable<string>;
  remove(path: string): Promise<void>;
  /**
   * Exclusively create `path` with `content`. Returns false if it already
   * exists (no overwrite). The primitive a lock file is built on.
   */
  createExclusive(path: string, content: string): Promise<boolean>;
  /** Set permissions if `path` exists; a missing path is not an error. */
  chmodIfExists(path: string, mode: number): Promise<void>;
}
