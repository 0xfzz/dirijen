/**
 * The single Node/Bun filesystem binding.
 *
 * Production source imports filesystem operations from `@dirijen/platform/fs`
 * instead of `node:fs` directly, keeping the OS boundary swappable. The
 * canonical `FileSystem` port lives in `@dirijen/protocol`; `NodeFileSystem`
 * implements it and the named exports keep the legacy `@dirijen/platform/fs`
 * import surface by delegating to the `nodeFileSystem` binding.
 */
import * as nodeFs from 'node:fs';
import * as nodeFsPromises from 'node:fs/promises';
import type {
  CpOptions,
  FileEncoding,
  FileEntry,
  FileHandlePort,
  FileStat,
  FileSystem,
  MkdirOptions,
  RmOptions,
  WriteFileOptions,
} from '@dirijen/protocol';
import { writeFileAtomic } from './atomic-write.ts';
import { createFsHelpers, type FsHelpers, type FsOps } from './ctx/fs-core.ts';
import { LineSplitter } from './ctx/line-splitter.ts';

export type {
  CpOptions,
  FileEncoding,
  FileEntry,
  FileHandlePort,
  FileStat,
  FileSystem,
  MkdirOptions,
  RmOptions,
  WriteFileOptions,
} from '@dirijen/protocol';

/** Legacy structural aliases kept for `@dirijen/platform/fs` consumers. */
export type Dirent<Name extends string | Buffer = string> = nodeFs.Dirent<Name>;
export type Stats = nodeFs.Stats;
export type FileHandle = FileHandlePort;

export interface NodeFileSystem extends FileSystem {
  readFile(path: string): Promise<Buffer>;
  readFile(path: string, encoding: FileEncoding): Promise<string>;
  readFileSync(path: string): Buffer;
  readFileSync(path: string | number, encoding: FileEncoding): string;
  copyFile(source: string, destination: string, mode?: number): Promise<void>;
  accessSync(path: string, mode?: number): void;
  chmodSync(path: string, mode: number): void;
  closeSync(fd: number): void;
  copyFileSync(source: string, destination: string, mode?: number): void;
  mkdirSync(path: string, options?: MkdirOptions | number): string | undefined;
  mkdtempSync(prefix: string): string;
  openSync(path: string, flags: string | number, mode?: number): number;
  readdirSync(path: string): string[];
  readdirSync(path: string, options: { readonly withFileTypes: true }): Dirent[];
  realpathSync(path: string): string;
  renameSync(oldPath: string, newPath: string): void;
  rmSync(path: string, options?: RmOptions): void;
  lstatSync(path: string): nodeFs.Stats;
  statSync(path: string): nodeFs.Stats;
  statSync(path: string, options: { readonly bigint: true }): nodeFs.BigIntStats;
  statSync(path: string, options?: nodeFs.StatSyncOptions): nodeFs.Stats | nodeFs.BigIntStats;
  unlinkSync(path: string): void;
  writeFileSync(path: string, data: string | Uint8Array, options?: FileEncoding | WriteFileOptions): void;
  createReadStream(path: string, options?: { encoding?: FileEncoding }): nodeFs.ReadStream;
  watch(path: string, listener: nodeFs.WatchListener<string>): nodeFs.FSWatcher;
  watch(path: string, options: nodeFs.WatchOptions, listener: nodeFs.WatchListener<string>): nodeFs.FSWatcher;
  readonly constants: typeof nodeFs.constants;
}

class NodeFileSystemBinding implements NodeFileSystem {
  private readonly helpers: FsHelpers;

  constructor() {
    const ops: FsOps = {
      readFile: ((path: string, encoding?: FileEncoding) =>
        encoding === undefined ? this.readFile(path) : this.readFile(path, encoding)) as FsOps['readFile'],
      writeFile: (path, data, options) => this.writeFile(path, data, options),
      appendFile: (path, data, options) => this.appendFile(path, data, options),
      readdir: ((path: string, options?: { readonly withFileTypes?: boolean }) =>
        options?.withFileTypes === true
          ? this.readdir(path, { withFileTypes: true })
          : this.readdir(path)) as FsOps['readdir'],
      stat: (path) => this.stat(path),
      lstat: (path) => this.lstat(path),
      realpath: (path) => this.realpath(path),
      mkdir: (path, options) => this.mkdir(path, options),
      mkdtemp: (prefix) => this.mkdtemp(prefix),
      rename: (oldPath, newPath) => this.rename(oldPath, newPath),
      cp: (source, destination, options) => this.cp(source, destination, options),
      rm: (path, options) => this.rm(path, options),
      unlink: (path) => this.unlink(path),
      open: (path, flags, mode) => this.open(path, flags, mode),
      chmod: (path, mode) => this.chmod(path, mode),
      access: (path, mode) => this.access(path, mode),
      existsSync: (path) => this.existsSync(path),
      readFileSync: (path, encoding) => this.readFileSync(path, encoding),
      readLines: (path) => this.readLines(path),
      writeFileAtomic: (path, data) => writeFileAtomic(path, data, {}, this),
    };
    this.helpers = createFsHelpers(ops);
  }

  async readFile(path: string): Promise<Buffer>;
  async readFile(path: string, encoding: FileEncoding): Promise<string>;
  async readFile(path: string, encoding?: FileEncoding): Promise<string | Buffer> {
    if (encoding === undefined) return nodeFsPromises.readFile(path);
    return (await nodeFsPromises.readFile(path, { encoding })) as string;
  }

  async writeFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void> {
    await nodeFsPromises.writeFile(path, data, {
      ...(typeof data === 'string' ? { encoding: options?.encoding ?? 'utf8' } : {}),
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    });
  }

  async appendFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void> {
    await nodeFsPromises.appendFile(path, data, {
      ...(typeof data === 'string' ? { encoding: options?.encoding ?? 'utf8' } : {}),
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    });
  }

  async readdir(path: string): Promise<string[]>;
  async readdir(path: string, options: { readonly withFileTypes: true }): Promise<FileEntry[]>;
  async readdir(
    path: string,
    options?: { readonly withFileTypes?: boolean },
  ): Promise<string[] | FileEntry[]> {
    if (options?.withFileTypes === true) return nodeFsPromises.readdir(path, { withFileTypes: true });
    return nodeFsPromises.readdir(path);
  }

  stat(path: string): Promise<FileStat> {
    return nodeFsPromises.stat(path);
  }

  lstat(path: string): Promise<FileStat> {
    return nodeFsPromises.lstat(path);
  }

  realpath(path: string): Promise<string> {
    return nodeFsPromises.realpath(path);
  }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    await nodeFsPromises.mkdir(path, options);
  }

  mkdtemp(prefix: string): Promise<string> {
    return nodeFsPromises.mkdtemp(prefix);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    await nodeFsPromises.rename(oldPath, newPath);
  }

  async cp(source: string, destination: string, options?: CpOptions): Promise<void> {
    await nodeFsPromises.cp(source, destination, options);
  }

  async rm(path: string, options?: RmOptions): Promise<void> {
    await nodeFsPromises.rm(path, options);
  }

  async unlink(path: string): Promise<void> {
    await nodeFsPromises.unlink(path);
  }

  async open(path: string, flags?: string | number, mode?: number): Promise<FileHandlePort> {
    const handle = await nodeFsPromises.open(path, flags ?? 'r', mode);
    return {
      read: async (buffer, offset, length, position) => {
        const result = await handle.read(buffer, offset, length, position);
        return { bytesRead: result.bytesRead };
      },
      write: async (buffer, offset, length) => {
        const result =
          offset !== undefined && length !== undefined
            ? await handle.write(buffer, offset, length)
            : await handle.write(buffer);
        return { bytesWritten: result.bytesWritten };
      },
      writeFile: async (data, options) => {
        await handle.writeFile(data, options);
      },
      stat: () => handle.stat(),
      close: () => handle.close(),
      sync: () => handle.sync(),
    };
  }

  async chmod(path: string, mode: number): Promise<void> {
    await nodeFsPromises.chmod(path, mode);
  }

  async access(path: string, mode?: number): Promise<void> {
    await nodeFsPromises.access(path, mode);
  }

  existsSync(path: string): boolean {
    return nodeFs.existsSync(path);
  }

  readFileSync(path: string): Buffer;
  readFileSync(path: string | number, encoding: FileEncoding): string;
  readFileSync(path: string | number, encoding?: FileEncoding): string | Buffer {
    if (encoding === undefined) return nodeFs.readFileSync(path as string);
    return nodeFs.readFileSync(path as string, encoding);
  }

  readLines(path: string): AsyncIterable<string> {
    return this.readLinesStream(path);
  }

  private async *readLinesStream(path: string): AsyncIterable<string> {
    const decoder = new TextDecoder('utf-8');
    const splitter = new LineSplitter();
    for await (const chunk of nodeFs.createReadStream(path)) {
      const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
      yield* splitter.push(text);
    }
    const tail = decoder.decode();
    if (tail) yield* splitter.push(tail);
    yield* splitter.flush();
  }

  read(path: string): Promise<string> {
    return this.helpers.read(path);
  }

  write(path: string, data: string): Promise<void> {
    return this.helpers.write(path, data);
  }

  append(path: string, data: string): Promise<void> {
    return this.helpers.append(path, data);
  }

  exists(path: string): Promise<boolean> {
    return this.helpers.exists(path);
  }

  list(path: string): Promise<string[]> {
    return this.helpers.list(path);
  }

  size(path: string): Promise<number> {
    return this.helpers.size(path);
  }

  remove(path: string): Promise<void> {
    return this.helpers.remove(path);
  }

  createExclusive(path: string, content: string): Promise<boolean> {
    return this.helpers.createExclusive(path, content);
  }

  chmodIfExists(path: string, mode: number): Promise<void> {
    return this.helpers.chmodIfExists(path, mode);
  }

  copyFile(source: string, destination: string, mode?: number): Promise<void> {
    return nodeFsPromises.copyFile(source, destination, mode);
  }

  accessSync(path: string, mode?: number): void {
    nodeFs.accessSync(path, mode);
  }

  chmodSync(path: string, mode: number): void {
    nodeFs.chmodSync(path, mode);
  }

  closeSync(fd: number): void {
    nodeFs.closeSync(fd);
  }

  copyFileSync(source: string, destination: string, mode?: number): void {
    nodeFs.copyFileSync(source, destination, mode);
  }

  mkdirSync(path: string, options?: MkdirOptions | number): string | undefined {
    return nodeFs.mkdirSync(path, options);
  }

  mkdtempSync(prefix: string): string {
    return nodeFs.mkdtempSync(prefix);
  }

  openSync(path: string, flags: string | number, mode?: number): number {
    return nodeFs.openSync(path, flags, mode);
  }

  readdirSync(path: string): string[];
  readdirSync(path: string, options: { readonly withFileTypes: true }): Dirent[];
  readdirSync(path: string, options?: { readonly withFileTypes?: boolean }): string[] | Dirent[] {
    if (options?.withFileTypes === true) return nodeFs.readdirSync(path, { withFileTypes: true });
    return nodeFs.readdirSync(path);
  }

  realpathSync(path: string): string {
    return nodeFs.realpathSync(path);
  }

  lstatSync(path: string): nodeFs.Stats {
    return nodeFs.lstatSync(path);
  }

  renameSync(oldPath: string, newPath: string): void {
    nodeFs.renameSync(oldPath, newPath);
  }

  rmSync(path: string, options?: RmOptions): void {
    nodeFs.rmSync(path, options);
  }

  statSync(path: string): nodeFs.Stats;
  statSync(path: string, options: { readonly bigint: true }): nodeFs.BigIntStats;
  statSync(path: string, options?: nodeFs.StatSyncOptions): nodeFs.Stats | nodeFs.BigIntStats {
    // Always throw on a missing entry: this wrapper promises a stat, never `undefined`. Newer `@types/node`
    // reports the `throwIfNoEntry: false` case in the return type, so it is pinned here, not cast away.
    if (options?.bigint === true) return nodeFs.statSync(path, { bigint: true, throwIfNoEntry: true });
    return nodeFs.statSync(path, { throwIfNoEntry: true });
  }

  unlinkSync(path: string): void {
    nodeFs.unlinkSync(path);
  }

  writeFileSync(path: string, data: string | Uint8Array, options?: FileEncoding | WriteFileOptions): void {
    if (typeof options === 'string') {
      nodeFs.writeFileSync(path, data, { encoding: options });
      return;
    }
    nodeFs.writeFileSync(path, data, options);
  }

  createReadStream(path: string, options?: { encoding?: FileEncoding }): nodeFs.ReadStream {
    return nodeFs.createReadStream(path, options);
  }

  watch(path: string, listener: nodeFs.WatchListener<string>): nodeFs.FSWatcher;
  watch(path: string, options: nodeFs.WatchOptions, listener: nodeFs.WatchListener<string>): nodeFs.FSWatcher;
  watch(
    path: string,
    optionsOrListener: nodeFs.WatchOptions | nodeFs.WatchListener<string>,
    maybeListener?: nodeFs.WatchListener<string>,
  ): nodeFs.FSWatcher {
    if (typeof optionsOrListener === 'function') {
      return nodeFs.watch(path, optionsOrListener);
    }
    return nodeFs.watch(path, optionsOrListener, maybeListener as nodeFs.WatchListener<string | Buffer>);
  }

  get constants(): typeof nodeFs.constants {
    return nodeFs.constants;
  }
}

export function createNodeFileSystem(): NodeFileSystem {
  return new NodeFileSystemBinding();
}

/** Production filesystem port backed by Node/Bun. */
export const nodeFileSystem: NodeFileSystem = new NodeFileSystemBinding();

// Legacy named-export compatibility: each wrapper delegates to `nodeFileSystem`.
export const constants: typeof nodeFs.constants = nodeFileSystem.constants;

export function readFile(path: string): Promise<Buffer>;
export function readFile(path: string, encoding: FileEncoding): Promise<string>;
export function readFile(path: string, encoding?: FileEncoding): Promise<Buffer | string> {
  return encoding === undefined ? nodeFileSystem.readFile(path) : nodeFileSystem.readFile(path, encoding);
}

export function writeFile(
  path: string,
  data: string | Uint8Array,
  options?: WriteFileOptions | FileEncoding | null,
): Promise<void> {
  const normalized =
    typeof options === 'string' ? { encoding: options } : options === null ? undefined : options;
  return nodeFileSystem.writeFile(path, data, normalized);
}

export function appendFile(
  path: string,
  data: string | Uint8Array,
  options?: WriteFileOptions | FileEncoding | null,
): Promise<void> {
  const normalized =
    typeof options === 'string' ? { encoding: options } : options === null ? undefined : options;
  return nodeFileSystem.appendFile(path, data, normalized);
}

export function readdir(path: string): Promise<string[]>;
export function readdir(path: string, options: { readonly withFileTypes: true }): Promise<FileEntry[]>;
export function readdir(
  path: string,
  options?: { readonly withFileTypes?: boolean },
): Promise<string[] | FileEntry[]> {
  return options?.withFileTypes === true
    ? nodeFileSystem.readdir(path, { withFileTypes: true })
    : nodeFileSystem.readdir(path);
}

export function stat(path: string): Promise<FileStat> {
  return nodeFileSystem.stat(path);
}

export function lstat(path: string): Promise<FileStat> {
  return nodeFileSystem.lstat(path);
}

export function realpath(path: string): Promise<string> {
  return nodeFileSystem.realpath(path);
}

export function mkdir(path: string, options?: MkdirOptions): Promise<void> {
  return nodeFileSystem.mkdir(path, options);
}

export function mkdtemp(prefix: string): Promise<string> {
  return nodeFileSystem.mkdtemp(prefix);
}

export function rename(oldPath: string, newPath: string): Promise<void> {
  return nodeFileSystem.rename(oldPath, newPath);
}

export function cp(source: string, destination: string, options?: CpOptions): Promise<void> {
  return nodeFileSystem.cp(source, destination, options);
}

export function rm(path: string, options?: RmOptions): Promise<void> {
  return nodeFileSystem.rm(path, options);
}

export function unlink(path: string): Promise<void> {
  return nodeFileSystem.unlink(path);
}

export function open(path: string, flags?: string | number, mode?: number): Promise<FileHandle> {
  return nodeFileSystem.open(path, flags, mode);
}

export function chmod(path: string, mode: number): Promise<void> {
  return nodeFileSystem.chmod(path, mode);
}

export function access(path: string, mode?: number): Promise<void> {
  return nodeFileSystem.access(path, mode);
}

export function copyFile(source: string, destination: string, mode?: number): Promise<void> {
  return nodeFileSystem.copyFile(source, destination, mode);
}

export function existsSync(path: string): boolean {
  return nodeFileSystem.existsSync(path);
}

export function readFileSync(path: string): Buffer;
export function readFileSync(path: string | number, encoding: FileEncoding): string;
export function readFileSync(path: string | number, encoding?: FileEncoding): string | Buffer {
  return encoding === undefined
    ? nodeFileSystem.readFileSync(path as string)
    : nodeFileSystem.readFileSync(path, encoding);
}

export function accessSync(path: string, mode?: number): void {
  nodeFileSystem.accessSync(path, mode);
}

export function chmodSync(path: string, mode: number): void {
  nodeFileSystem.chmodSync(path, mode);
}

export function closeSync(fd: number): void {
  nodeFileSystem.closeSync(fd);
}

export function copyFileSync(source: string, destination: string, mode?: number): void {
  nodeFileSystem.copyFileSync(source, destination, mode);
}

export function mkdirSync(path: string, options?: MkdirOptions | number): string | undefined {
  return nodeFileSystem.mkdirSync(path, options);
}

export function mkdtempSync(prefix: string): string {
  return nodeFileSystem.mkdtempSync(prefix);
}

export function openSync(path: string, flags: string | number, mode?: number): number {
  return nodeFileSystem.openSync(path, flags, mode);
}

export function readdirSync(path: string): string[];
export function readdirSync(path: string, options: { readonly withFileTypes: true }): Dirent[];
export function readdirSync(
  path: string,
  options?: { readonly withFileTypes?: boolean },
): string[] | Dirent[] {
  return options?.withFileTypes === true
    ? nodeFileSystem.readdirSync(path, { withFileTypes: true })
    : nodeFileSystem.readdirSync(path);
}

export function realpathSync(path: string): string {
  return nodeFileSystem.realpathSync(path);
}

export function lstatSync(path: string): nodeFs.Stats {
  return nodeFileSystem.lstatSync(path);
}

export function renameSync(oldPath: string, newPath: string): void {
  nodeFileSystem.renameSync(oldPath, newPath);
}

export function rmSync(path: string, options?: RmOptions): void {
  nodeFileSystem.rmSync(path, options);
}

export function statSync(path: string): nodeFs.Stats;
export function statSync(path: string, options: { readonly bigint: true }): nodeFs.BigIntStats;
export function statSync(path: string, options?: nodeFs.StatSyncOptions): nodeFs.Stats | nodeFs.BigIntStats {
  return options?.bigint === true
    ? nodeFileSystem.statSync(path, { bigint: true })
    : nodeFileSystem.statSync(path);
}

export function unlinkSync(path: string): void {
  nodeFileSystem.unlinkSync(path);
}

export function writeFileSync(
  path: string,
  data: string | Uint8Array,
  options?: FileEncoding | WriteFileOptions,
): void {
  nodeFileSystem.writeFileSync(path, data, options);
}

export function createReadStream(path: string, options?: { encoding?: FileEncoding }): nodeFs.ReadStream {
  return nodeFileSystem.createReadStream(path, options);
}

export function watch(path: string, listener: nodeFs.WatchListener<string>): nodeFs.FSWatcher;
export function watch(
  path: string,
  options: nodeFs.WatchOptions,
  listener: nodeFs.WatchListener<string>,
): nodeFs.FSWatcher;
export function watch(
  path: string,
  optionsOrListener: nodeFs.WatchOptions | nodeFs.WatchListener<string>,
  maybeListener?: nodeFs.WatchListener<string>,
): nodeFs.FSWatcher {
  return typeof optionsOrListener === 'function'
    ? nodeFileSystem.watch(path, optionsOrListener)
    : nodeFileSystem.watch(path, optionsOrListener, maybeListener as nodeFs.WatchListener<string>);
}
