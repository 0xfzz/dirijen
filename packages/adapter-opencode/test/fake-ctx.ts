/**
 * In-memory `AdapterCtx` for adapter tests: no real home, filesystem, clock,
 * binary lookup, process table, or network socket is touched.
 */
import { posix } from 'node:path';
import { createCtx } from '@dirijen/platform';
import type {
  AdapterCtx,
  ByteStream,
  Child,
  FetchLike,
  FileEntry,
  FileHandlePort,
  FileStat,
  SpawnOpts,
} from '@dirijen/protocol/adapter';

export interface FakeCtxOptions {
  files?: Record<string, string>;
  dirs?: readonly string[];
  env?: Record<string, string>;
  homeDir?: string;
  tmpDir?: string;
  cwd?: string;
  now?: number;
  which?: Record<string, string | null>;
  spawn?: (cmd: string, args: string[], opts: SpawnOpts) => Child;
  alive?: readonly number[];
  fetchImpl?: FetchLike;
}

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

function eexist(path: string): Error {
  return Object.assign(new Error(`EEXIST: ${path}`), { code: 'EEXIST' });
}

async function* fromText(text: string): AsyncIterable<string> {
  if (text !== '') yield text;
}

export function fakeChild(stdout = '', stderr = '', exitCode = 0, pid = 4242): Child {
  return {
    pid,
    stdout: fromText(stdout),
    stderr: fromText(stderr),
    exited: Promise.resolve(exitCode),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => exitCode,
  };
}

export function createFakeCtx(opts: FakeCtxOptions = {}): AdapterCtx {
  const fileMap = new Map<string, Uint8Array>();
  const dirSet = new Set<string>(['/']);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const normalize = (path: string): string => posix.normalize(path);
  const ensureDir = (path: string): void => {
    let current = normalize(path);
    while (current !== '/' && current !== '.') {
      dirSet.add(current);
      current = posix.dirname(current);
    }
  };
  const putFile = (path: string, data: string | Uint8Array): void => {
    const target = normalize(path);
    ensureDir(posix.dirname(target));
    fileMap.set(target, typeof data === 'string' ? encoder.encode(data) : data);
  };
  const listEntries = (path: string): Array<{ name: string; full: string }> => {
    const root = normalize(path);
    const prefix = root === '/' ? '/' : `${root}/`;
    const names = new Map<string, string>();
    for (const file of fileMap.keys()) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      if (!rest) continue;
      const name = rest.split('/')[0] ?? '';
      if (name) names.set(name, `${prefix}${name}`);
    }
    for (const dir of dirSet) {
      if (dir === root || !dir.startsWith(prefix)) continue;
      const rest = dir.slice(prefix.length);
      if (!rest) continue;
      const name = rest.split('/')[0] ?? '';
      if (name) names.set(name, `${prefix}${name}`);
    }
    return [...names.entries()]
      .map(([name, full]) => ({ name, full }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };
  const statOf = (path: string): FileStat => {
    const target = normalize(path);
    const isDir = dirSet.has(target);
    const bytes = fileMap.get(target);
    if (!isDir && bytes === undefined) throw enoent(target);
    return {
      isDirectory: () => isDir,
      isFile: () => bytes !== undefined,
      isSymbolicLink: () => false,
      size: bytes?.byteLength ?? 0,
      mtimeMs: 1,
    };
  };
  const readBytes = (path: string): Uint8Array => {
    const bytes = fileMap.get(normalize(path));
    if (bytes === undefined) throw enoent(path);
    return bytes;
  };

  for (const dir of opts.dirs ?? []) ensureDir(dir);
  for (const [path, text] of Object.entries(opts.files ?? {})) putFile(path, text);

  const fs: AdapterCtx['fs'] = {
    readFile: (async (path: string, encoding?: string) => {
      const bytes = readBytes(path);
      return encoding === undefined ? new Uint8Array(bytes) : decoder.decode(bytes);
    }) as AdapterCtx['fs']['readFile'],
    writeFile: async (path, data) => {
      putFile(path, data);
    },
    appendFile: async (path, data) => {
      const previous = fileMap.get(normalize(path));
      const addition = typeof data === 'string' ? encoder.encode(data) : data;
      if (previous === undefined) {
        putFile(path, addition);
        return;
      }
      const merged = new Uint8Array(previous.byteLength + addition.byteLength);
      merged.set(previous, 0);
      merged.set(addition, previous.byteLength);
      putFile(path, merged);
    },
    readdir: (async (path: string, options?: { readonly withFileTypes?: boolean }) => {
      const target = normalize(path);
      if (!dirSet.has(target) && ![...fileMap.keys()].some((file) => file.startsWith(`${target}/`))) {
        throw enoent(path);
      }
      const entries = listEntries(target);
      if (options?.withFileTypes === true) {
        return entries.map((entry): FileEntry => {
          const isDir = dirSet.has(entry.full);
          const isFile = fileMap.has(entry.full);
          return {
            name: entry.name,
            isDirectory: () => isDir,
            isFile: () => isFile,
            isSymbolicLink: () => false,
          };
        });
      }
      return entries.map((entry) => entry.name);
    }) as AdapterCtx['fs']['readdir'],
    stat: async (path) => statOf(path),
    lstat: async (path) => statOf(path),
    realpath: async (path) => normalize(path),
    mkdir: async (path, options) => {
      const target = normalize(path);
      if (options?.recursive) ensureDir(target);
      else {
        if (dirSet.has(target)) return;
        ensureDir(posix.dirname(target));
        dirSet.add(target);
      }
    },
    mkdtemp: async (prefix) => {
      const target = normalize(`${prefix}${dirSet.size + 1}`);
      ensureDir(target);
      return target;
    },
    rename: async (oldPath, newPath) => {
      const from = normalize(oldPath);
      const to = normalize(newPath);
      const bytes = fileMap.get(from);
      if (bytes === undefined) throw enoent(oldPath);
      fileMap.delete(from);
      putFile(to, bytes);
    },
    cp: async (source, destination) => {
      putFile(destination, readBytes(source));
    },
    rm: async (path, options) => {
      const target = normalize(path);
      let found = false;
      for (const key of [...fileMap.keys()]) {
        if (key === target || (options?.recursive === true && key.startsWith(`${target}/`))) {
          fileMap.delete(key);
          found = true;
        }
      }
      for (const dir of [...dirSet]) {
        if (dir === target || (options?.recursive === true && dir.startsWith(`${target}/`))) {
          dirSet.delete(dir);
          found = true;
        }
      }
      if (!found && options?.force !== true) throw enoent(path);
    },
    unlink: async (path) => {
      if (!fileMap.delete(normalize(path))) throw enoent(path);
    },
    open: (async (path: string, flags?: string | number): Promise<FileHandlePort> => {
      const write = typeof flags === 'string' && flags.includes('w');
      if (typeof flags === 'string' && flags.includes('x') && fileMap.has(normalize(path))) {
        throw eexist(path);
      }
      let position = 0;
      let chunks: Uint8Array[] = write ? [] : [readBytes(path)];
      return {
        read: async (buffer, offset, length, pos) => {
          const source = chunks[0] ?? new Uint8Array();
          const start = pos ?? position;
          const slice = source.subarray(start, start + length);
          buffer.set(slice, offset);
          position = start + slice.length;
          return { bytesRead: slice.length };
        },
        write: async (buffer, offset = 0, length = buffer.byteLength - offset) => {
          chunks.push(buffer.subarray(offset, offset + length));
          return { bytesWritten: length };
        },
        writeFile: async (data) => {
          chunks = [typeof data === 'string' ? encoder.encode(data) : data];
        },
        stat: async () => statOf(path),
        close: async () => {
          if (write) {
            const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            putFile(path, merged);
          }
        },
        sync: async () => {},
      };
    }) as AdapterCtx['fs']['open'],
    chmod: async () => {},
    access: async (path) => {
      const target = normalize(path);
      if (!dirSet.has(target) && !fileMap.has(target)) throw enoent(path);
    },
    existsSync: (path) => {
      const target = normalize(path);
      return dirSet.has(target) || fileMap.has(target);
    },
    readFileSync: (path, _encoding) => decoder.decode(readBytes(path)),
    read: async (path) => decoder.decode(readBytes(path)),
    write: async (path, data) => putFile(path, data),
    append: async (path, data) => {
      const previous = fileMap.has(normalize(path)) ? decoder.decode(readBytes(path)) : '';
      putFile(path, previous + data);
    },
    exists: async (path) => {
      const target = normalize(path);
      return dirSet.has(target) || fileMap.has(target);
    },
    list: async (path) => {
      try {
        return listEntries(path).map((entry) => entry.name);
      } catch {
        return [];
      }
    },
    size: async (path) => fileMap.get(normalize(path))?.byteLength ?? 0,
    readLines: async function* (path: string) {
      const text = decoder.decode(readBytes(path));
      const lines = text.split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      for (const line of lines) yield line.endsWith('\r') ? line.slice(0, -1) : line;
    },
    remove: async (path) => {
      fileMap.delete(normalize(path));
      dirSet.delete(normalize(path));
    },
    createExclusive: async (path, content) => {
      const target = normalize(path);
      if (fileMap.has(target) || dirSet.has(target)) return false;
      putFile(target, content);
      return true;
    },
    chmodIfExists: async () => {},
  };

  const aliveSet = new Set(opts.alive ?? []);
  const locks = new Set<string>();
  const base = createCtx({ quiet: true, env: opts.env ?? {} });
  const { fetch: _hostFetch, ...baseWithoutFetch } = base;
  const env = opts.env ?? {};
  const spawn =
    opts.spawn ??
    ((cmd: string, args: string[], _spawnOpts: SpawnOpts): Child => {
      void cmd;
      void args;
      return fakeChild();
    });

  return {
    ...baseWithoutFetch,
    fs,
    spawn,
    lines: async function* lines(stream: ByteStream) {
      let pending = '';
      const textDecoder = new TextDecoder();
      for await (const chunk of stream) {
        pending += typeof chunk === 'string' ? chunk : textDecoder.decode(chunk, { stream: true });
        let index = pending.indexOf('\n');
        while (index !== -1) {
          const line = pending.slice(0, index);
          pending = pending.slice(index + 1);
          yield line.endsWith('\r') ? line.slice(0, -1) : line;
          index = pending.indexOf('\n');
        }
      }
      pending += textDecoder.decode();
      if (pending !== '') yield pending.endsWith('\r') ? pending.slice(0, -1) : pending;
    },
    process: {
      pid: 1000,
      platform: 'linux',
      isAlive: (pid) => aliveSet.has(pid),
      claimLock: (path) => void locks.add(path),
      releaseLock: (path) => void locks.delete(path),
      holdsLock: (path) => locks.has(path),
    },
    env: () => env,
    homeDir: () => opts.homeDir ?? '/fake/home',
    tmpDir: () => opts.tmpDir ?? '/fake/tmp',
    cwd: () => opts.cwd ?? '/fake/workspace',
    randomId: () => 'fake-id',
    clock: { now: () => opts.now ?? 1234 },
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    which: async (cmd) => opts.which?.[cmd] ?? null,
    sleep: async () => {},
    ...(opts.fetchImpl === undefined ? {} : { fetch: opts.fetchImpl }),
  };
}
