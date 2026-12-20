/**
 * The single OS filesystem binding.
 *
 * Production source imports filesystem operations from `@dirijen/platform/fs`
 * instead of `node:fs` directly, keeping the OS boundary swappable and making
 * the "no filesystem imports outside platform" guard meaningful. Host services
 * accept a `FileSystem` port (defaulting to `nodeFileSystem`) so tests can pass
 * an in-memory fake instead of touching the host filesystem.
 */
import * as nodeFs from 'node:fs';
import * as nodeFsPromises from 'node:fs/promises';

export type { Dirent, Stats } from 'node:fs';

/** Structural stat result exposed by the injectable filesystem port. */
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
  writeFile(data: string | Uint8Array, options?: { encoding?: BufferEncoding }): Promise<void>;
  stat(): Promise<FileStat>;
  close(): Promise<void>;
  sync(): Promise<void>;
}

export interface WriteFileOptions {
  readonly encoding?: BufferEncoding;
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
 * The injectable filesystem port used by host services.
 *
 * Implementations may be backed by Node, Bun (`Bun.file`/`Bun.write`), or an
 * in-memory fake. Only the operations host services need are exposed so a fake
 * stays small.
 */
export interface FileSystem {
  readFile(path: string): Promise<Buffer>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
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
  access(path: string): Promise<void>;
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: 'utf8'): string;
}

class NodeFileSystem implements FileSystem {
  async readFile(path: string): Promise<Buffer>;
  async readFile(path: string, encoding: 'utf8'): Promise<string>;
  async readFile(path: string, encoding?: 'utf8'): Promise<string | Buffer> {
    if (encoding === 'utf8') return Bun.file(path).text();
    return Buffer.from(await Bun.file(path).arrayBuffer());
  }

  async writeFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void> {
    if (options?.mode !== undefined) {
      await nodeFsPromises.writeFile(path, data, {
        ...(typeof data === 'string' ? { encoding: 'utf8' as const } : {}),
        mode: options.mode,
      });
      return;
    }
    await Bun.write(path, data);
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
    const handle = await nodeFsPromises.open(path, flags, mode);
    return {
      read: async (buffer, offset, length, position) => {
        const result = await handle.read(buffer, offset, length, position);
        return { bytesRead: result.bytesRead };
      },
      write: async (buffer, offset, length) => {
        const result = await handle.write(buffer, offset, length);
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

  async access(path: string): Promise<void> {
    await nodeFsPromises.access(path);
  }

  existsSync(path: string): boolean {
    return nodeFs.existsSync(path);
  }

  readFileSync(path: string, encoding: 'utf8'): string {
    return nodeFs.readFileSync(path, encoding);
  }
}

export function createNodeFileSystem(): FileSystem {
  return new NodeFileSystem();
}

/** Production filesystem port backed by Node/Bun. */
export const nodeFileSystem: FileSystem = new NodeFileSystem();
export {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
} from 'node:fs';
export type { FileHandle } from 'node:fs/promises';
export {
  access,
  appendFile,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
