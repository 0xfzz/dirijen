/**
 * Contract test for the canonical `FileSystem` port: one in-memory fake
 * implementation is accepted by every platform consumer (workspace service,
 * media store, JSON file helpers, module containment) without touching the host
 * filesystem.
 */
import assert from 'node:assert/strict';
import { posix, resolve } from 'node:path';
import { test } from 'node:test';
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
import { readJsonFile, readJsonFileSync, writeJsonAtomic } from '../src/json-file.ts';
import { createMediaStore, type ImageTranscoderPort } from '../src/media.ts';
import { resolveContainedEntry } from '../src/module-loader.ts';
import { createWorkspaceFsService } from '../src/workspace-fs.ts';
import { posixKey } from './host-paths.ts';

const { dirname, join } = posix;
const normalize = (path: string): string => posix.normalize(posixKey(path));

const enoent = (path: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

const eexist = (path: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`EEXIST: ${path}`), { code: 'EEXIST' });

const isUnder = (path: string, parent: string): boolean =>
  path === parent || path.startsWith(parent === '/' ? '/' : `${parent}/`);

class MemoryFileSystem implements FileSystem {
  private readonly files = new Map<string, { bytes: Uint8Array; mtimeMs: number }>();
  private readonly dirs = new Map<string, number>();
  private clock = 1;

  constructor(initialDirs: readonly string[] = ['/']) {
    for (const dir of initialDirs) this.ensureDir(dir);
  }

  private ensureDir(path: string): void {
    const normalized = normalize(path);
    let current = normalized;
    while (true) {
      if (!this.dirs.has(current)) this.dirs.set(current, ++this.clock);
      if (current === '/' || current === '.') break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  private statOf(path: string): FileStat {
    const normalized = normalize(path);
    const file = this.files.get(normalized);
    if (file !== undefined) {
      return {
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size: file.bytes.byteLength,
        mtimeMs: file.mtimeMs,
      };
    }
    const dirMtime = this.dirs.get(normalized);
    if (dirMtime !== undefined) {
      return {
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => false,
        size: 0,
        mtimeMs: dirMtime,
      };
    }
    throw enoent(path);
  }

  private bytes(path: string): Uint8Array {
    const file = this.files.get(normalize(path));
    if (file === undefined) throw enoent(path);
    return file.bytes;
  }

  listPaths(): string[] {
    return [...this.files.keys()].sort();
  }

  async readFile(path: string): Promise<Uint8Array>;
  async readFile(path: string, encoding: FileEncoding): Promise<string>;
  async readFile(path: string, encoding?: FileEncoding): Promise<Uint8Array | string> {
    const bytes = this.bytes(path);
    if (encoding === undefined) return bytes.slice();
    return Buffer.from(bytes).toString(encoding);
  }

  writeFile(path: string, data: string | Uint8Array, _options?: WriteFileOptions): Promise<void> {
    const normalized = normalize(path);
    const parent = dirname(normalized);
    if (!this.dirs.has(parent)) throw enoent(parent);
    const bytes = typeof data === 'string' ? Buffer.from(data) : new Uint8Array(data);
    this.files.set(normalized, { bytes, mtimeMs: ++this.clock });
    return Promise.resolve();
  }

  appendFile(path: string, data: string | Uint8Array, options?: WriteFileOptions): Promise<void> {
    const normalized = normalize(path);
    const existing = this.files.get(normalized)?.bytes ?? new Uint8Array();
    const addition = typeof data === 'string' ? Buffer.from(data) : new Uint8Array(data);
    const next = new Uint8Array(existing.byteLength + addition.byteLength);
    next.set(existing);
    next.set(addition, existing.byteLength);
    return this.writeFile(normalized, next, options);
  }

  async readdir(path: string): Promise<string[]>;
  async readdir(path: string, options: { readonly withFileTypes: true }): Promise<FileEntry[]>;
  async readdir(
    path: string,
    options?: { readonly withFileTypes?: boolean },
  ): Promise<string[] | FileEntry[]> {
    const normalized = normalize(path);
    if (!this.dirs.has(normalized)) throw enoent(path);
    const names = new Set<string>();
    for (const file of this.files.keys()) {
      if (dirname(file) === normalized) names.add(file.slice(normalized === '/' ? 1 : normalized.length + 1));
    }
    for (const dir of this.dirs.keys()) {
      if (dir !== normalized && dirname(dir) === normalized) {
        names.add(dir.slice(normalized === '/' ? 1 : normalized.length + 1));
      }
    }
    const sorted = [...names].sort();
    if (options?.withFileTypes === true) {
      return sorted.map((name) => {
        const full = join(normalized, name);
        const stat = this.statOf(full);
        return {
          name,
          isDirectory: () => stat.isDirectory(),
          isFile: () => stat.isFile(),
          isSymbolicLink: () => false,
        };
      });
    }
    return sorted;
  }

  async stat(path: string): Promise<FileStat> {
    return this.statOf(path);
  }

  async lstat(path: string): Promise<FileStat> {
    return this.statOf(path);
  }

  async realpath(path: string): Promise<string> {
    return resolve(normalize(path));
  }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    const normalized = normalize(path);
    if (this.files.has(normalized)) throw eexist(path);
    if (this.dirs.has(normalized)) {
      if (options?.recursive === true) return;
      throw eexist(path);
    }
    if (options?.recursive === true) {
      this.ensureDir(normalized);
      return;
    }
    const parent = dirname(normalized);
    if (!this.dirs.has(parent)) throw enoent(parent);
    this.dirs.set(normalized, ++this.clock);
  }

  async mkdtemp(prefix: string): Promise<string> {
    const dir = `${normalize(prefix)}-${++this.clock}`;
    this.ensureDir(dir);
    return dir;
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const from = normalize(oldPath);
    const to = normalize(newPath);
    const file = this.files.get(from);
    if (file === undefined) throw enoent(oldPath);
    this.files.delete(from);
    this.files.set(to, file);
  }

  async cp(source: string, destination: string, options?: CpOptions): Promise<void> {
    const from = normalize(source);
    const to = normalize(destination);
    for (const [path, file] of [...this.files]) {
      if (isUnder(path, from)) {
        const target = `${to}${path.slice(from.length)}`;
        if (options?.recursive !== true && target !== to) continue;
        this.files.set(target, { bytes: file.bytes.slice(), mtimeMs: ++this.clock });
      }
    }
  }

  async rm(path: string, options?: RmOptions): Promise<void> {
    const normalized = normalize(path);
    const hadFile = this.files.delete(normalized);
    const hadDir = this.dirs.delete(normalized);
    if (hadDir && options?.recursive === true) {
      for (const key of [...this.files.keys()]) {
        if (isUnder(key, normalized)) this.files.delete(key);
      }
      for (const key of [...this.dirs.keys()]) {
        if (isUnder(key, normalized)) this.dirs.delete(key);
      }
    }
    if (!hadFile && !hadDir && options?.force !== true) throw enoent(path);
  }

  async unlink(path: string): Promise<void> {
    if (!this.files.delete(normalize(path))) throw enoent(path);
  }

  async open(path: string, _flags?: string | number, _mode?: number): Promise<FileHandlePort> {
    const full = normalize(path);
    return {
      read: async (buffer, offset, length, position) => {
        const bytes = this.files.get(full)?.bytes ?? new Uint8Array();
        const start = position ?? 0;
        const slice = bytes.subarray(start, start + length);
        buffer.set(slice, offset);
        return { bytesRead: slice.byteLength };
      },
      write: async (buffer, offset = 0, length = buffer.byteLength - offset) => {
        await this.writeFile(full, buffer.subarray(offset, offset + length));
        return { bytesWritten: length };
      },
      writeFile: async (data, options) => {
        await this.writeFile(
          full,
          typeof data === 'string' ? data : data,
          options?.encoding === undefined ? undefined : { encoding: options.encoding },
        );
      },
      stat: async () => this.statOf(full),
      close: async () => {},
      sync: async () => {},
    };
  }

  async chmod(_path: string, _mode: number): Promise<void> {}

  async access(path: string, _mode?: number): Promise<void> {
    const normalized = normalize(path);
    if (this.files.has(normalized) || this.dirs.has(normalized)) return;
    throw enoent(path);
  }

  existsSync(path: string): boolean {
    const normalized = normalize(path);
    return this.files.has(normalized) || this.dirs.has(normalized);
  }

  readFileSync(path: string, encoding: FileEncoding): string {
    return Buffer.from(this.bytes(path)).toString(encoding);
  }

  async read(path: string): Promise<string> {
    return (await this.readFile(path, 'utf8')) as string;
  }

  write(path: string, data: string): Promise<void> {
    return this.writeFile(path, data);
  }

  append(path: string, data: string): Promise<void> {
    return this.appendFile(path, data);
  }

  exists(path: string): Promise<boolean> {
    return this.access(path).then(
      () => true,
      () => false,
    );
  }

  list(path: string): Promise<string[]> {
    return this.readdir(path).catch(() => []);
  }

  size(path: string): Promise<number> {
    return this.stat(path).then(
      (info) => info.size,
      () => 0,
    );
  }

  async *readLines(path: string): AsyncIterable<string> {
    const text = await this.read(path);
    for (const line of text.split(/\r?\n/)) {
      if (line !== '') yield line;
    }
  }

  remove(path: string): Promise<void> {
    return this.rm(path, { force: true });
  }

  createExclusive(path: string, content: string): Promise<boolean> {
    if (this.existsSync(path)) return Promise.resolve(false);
    return this.writeFile(path, content).then(() => true);
  }

  chmodIfExists(path: string, mode: number): Promise<void> {
    return this.existsSync(path) ? this.chmod(path, mode) : Promise.resolve();
  }

  realpathSync(path: string): string {
    return resolve(normalize(path));
  }

  statSync(
    path: string,
    _options: { readonly bigint: true },
  ): { readonly mtimeNs: bigint; readonly size: bigint } {
    const info = this.statOf(path);
    return { mtimeNs: BigInt(info.mtimeMs), size: BigInt(info.size) };
  }
}

test('FileSystem contract: fake satisfies platform workspace/media/json/module consumers', async () => {
  const fs = new MemoryFileSystem(['/mem', '/mem/work', '/mem/work/repo', '/mem/home']);
  await fs.writeFile('/mem/state.json', '{"count":4}');
  const decoded = await readJsonFile('/mem/state.json', (value) => value as { count: number }, fs);
  assert.equal(decoded.count, 4);
  assert.deepEqual(readJsonFileSync('/mem/state.json', undefined, fs), { count: 4 });
  await writeJsonAtomic('/mem/atomic.json', { ok: true }, {}, fs);
  assert.deepEqual(JSON.parse(fs.readFileSync('/mem/atomic.json', 'utf8')), { ok: true });

  const workspace = createWorkspaceFsService({
    fs,
    git: {
      exec: async () => ({ ok: false, code: 'spawn-error', message: 'git disabled' }),
    },
    homeDir: () => '/mem/home',
    cwd: () => '/mem/work',
  });
  const listing = await workspace.listDirectoryFolders();
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    ['repo'],
  );
  const created = await workspace.createDirectory('/mem/work', 'fresh');
  assert.equal(created.path, resolve('/mem/work/fresh'));
  const files = await workspace.listWorkspaceFiles({ cwd: '/mem/work', query: 'fresh' });
  assert.ok(files.files.some((entry) => entry.relPath === 'fresh'));

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const transcoder: ImageTranscoderPort = {
    async transcode() {
      return { bytes: png, mediaType: 'image/png', width: 4, height: 4 };
    },
  };
  const media = createMediaStore({ dir: '/mem/media', fs, transcoder });
  const stored = await media.put({ data: png, mediaType: 'image/png', name: 'shot.png' });
  assert.ok(stored !== undefined);
  const readBack = await media.read(stored.mediaId);
  assert.deepEqual([...(readBack?.bytes ?? [])], [...png]);
  assert.equal(await media.has(stored.mediaId), true);
  assert.ok(fs.listPaths().some((path) => path.startsWith('/mem/media/')));
  await media.delete(stored.mediaId);
  assert.equal(await media.has(stored.mediaId), false);

  assert.equal(resolveContainedEntry('/mem/work', 'repo', fs), resolve('/mem/work/repo'));
  assert.equal(resolveContainedEntry('/mem/work', '../home', fs), null);
});
