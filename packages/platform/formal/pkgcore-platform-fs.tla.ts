/**
 * DIRECT — exercises `packages/platform/src/ctx/fs-core.ts` (`createFsFromOps`,
 * delegated by `packages/platform/src/ctx/fs.ts` `createFs`) over injected
 * `FsOps` fakes (atomic write delegation, mkdir/chmod tightened helper policy,
 * exclusive-create EEXIST handling, close-in-finally, error swallowing), and
 * the canonical `FileSystem` port surface on `nodeFileSystem` /
 * `createNodeFileSystem()` exported by `packages/platform/src/fs.ts`.
 *
 * @covers packages/platform/src/ctx/fs.ts
 * @covers packages/platform/src/ctx/fs-core.ts
 * @covers packages/platform/src/fs.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed fake ops and literal paths/modes; one handle operation per call.
 * No constraints or symmetry reductions.
 * Exclusions: real host filesystem reads/writes through `nodeFileSystem`,
 * `readLines` stream/readline framing (`node:readline` is unsupported by
 * TLA-ts), actual Node/Bun errors beyond modeled `EEPROM`/`EEXIST` shapes.
 */
import { createFsFromOps, type FsOps } from '../src/ctx/fs-core.ts';
import { createNodeFileSystem, nodeFileSystem } from '../src/fs.ts';

type CaseId =
  | 'fs_port_surface'
  | 'read_write_append'
  | 'mkdir_tightening'
  | 'chmod_if_exists'
  | 'size_and_fallbacks'
  | 'remove_exclusive'
  | 'exclusive_errors'
  | 'exists_and_list'
  | 'read_lines_delegate';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

type OpEvent = string;

interface FakeHandle {
  writeFile(data: string, options?: { encoding?: 'utf8' }): Promise<void>;
  close(): Promise<void>;
}

const makeOps = (events: OpEvent[], overrides: Partial<FsOps> = {}): FsOps => {
  const base: FsOps = {
    readFile: (async (path: string, encoding?: 'utf8') => {
      if (encoding === undefined) {
        events.push(`read-bytes:${path}`);
        return new Uint8Array();
      }
      events.push(`read:${path}:${encoding}`);
      return 'file-content';
    }) as FsOps['readFile'],
    writeFile: async (path, data) => {
      events.push(`write-file:${path}:${String(data)}`);
    },
    writeFileAtomic: async (path, data) => {
      events.push(`write:${path}:${data}`);
    },
    appendFile: async (path, data, opts) => {
      events.push(`append:${path}:${data}:${opts?.encoding}:${opts?.mode}`);
    },
    readdir: (async (path: string, opts?: { readonly withFileTypes?: boolean }) => {
      events.push(`readdir:${path}`);
      return opts?.withFileTypes === true ? [] : ['a', 'b'];
    }) as FsOps['readdir'],
    stat: async (path) => {
      events.push(`stat:${path}`);
      return {
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size: 42,
        mtimeMs: 1,
      };
    },
    lstat: async (path) => {
      events.push(`lstat:${path}`);
      return {
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size: 0,
        mtimeMs: 1,
      };
    },
    realpath: async (path) => {
      events.push(`realpath:${path}`);
      return path;
    },
    mkdir: async (path, opts) => {
      events.push(`mkdir:${path}:${opts?.recursive}:${opts?.mode}`);
    },
    mkdtemp: async (prefix) => {
      events.push(`mkdtemp:${prefix}`);
      return `${prefix}tmp`;
    },
    rename: async (oldPath, newPath) => {
      events.push(`rename:${oldPath}:${newPath}`);
    },
    cp: async (source, destination) => {
      events.push(`cp:${source}:${destination}`);
    },
    rm: async (path, opts) => {
      events.push(`rm:${path}:${opts?.force}`);
    },
    unlink: async (path) => {
      events.push(`unlink:${path}`);
    },
    open: (async (path: string, flags?: string | number, mode?: number): Promise<FakeHandle> => {
      events.push(`open:${path}:${flags}:${mode}`);
      return {
        writeFile: async (data, opts) => {
          events.push(`handle-write:${data}:${opts?.encoding}`);
        },
        close: async () => {
          events.push('handle-close');
        },
      };
    }) as unknown as FsOps['open'],
    chmod: async (path, mode) => {
      events.push(`chmod:${path}:${mode}`);
    },
    access: async (path) => {
      events.push(`access:${path}`);
    },
    existsSync: (path) => {
      events.push(`exists-sync:${path}`);
      return false;
    },
    readFileSync: (path, encoding) => {
      events.push(`read-sync:${path}:${encoding}`);
      return '';
    },
    readLines: async function* (path) {
      events.push(`readlines:${path}`);
      yield 'l1';
      yield 'l2';
    },
  };
  return { ...base, ...overrides };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'fs_port_surface') {
    const fresh = createNodeFileSystem();
    if (fresh === nodeFileSystem) return false;
    const methods = [
      'readFile',
      'writeFile',
      'appendFile',
      'readdir',
      'stat',
      'lstat',
      'realpath',
      'mkdir',
      'mkdtemp',
      'rename',
      'cp',
      'rm',
      'unlink',
      'open',
      'chmod',
      'access',
      'existsSync',
      'readFileSync',
      'read',
      'write',
      'append',
      'exists',
      'list',
      'size',
      'readLines',
      'remove',
      'createExclusive',
      'chmodIfExists',
    ];
    for (const method of methods) {
      if (typeof (nodeFileSystem as unknown as Record<string, unknown>)[method] !== 'function') return false;
      if (typeof (fresh as unknown as Record<string, unknown>)[method] !== 'function') return false;
    }
    return true;
  }
  if (id === 'read_write_append') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(makeOps(events));
    const read = await fs.read('/a/b.txt');
    await fs.write('/a/b.txt', 'new');
    await fs.append('/a/dir/b.txt', 'more');
    if (read !== 'file-content') return false;
    if (events[0] !== 'read:/a/b.txt:utf8') return false;
    if (events[1] !== 'write:/a/b.txt:new') return false;
    if (events[2] !== 'mkdir:/a/dir:true:448') return false;
    if (events[3] !== 'append:/a/dir/b.txt:more:utf8:384') return false;
    return events.length === 4;
  }
  if (id === 'mkdir_tightening') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(
      makeOps(events, {
        chmod: async (path, mode) => {
          events.push(`chmod:${path}:${mode}`);
        },
      }),
    );
    await fs.mkdir('/d');
    if (events.join('|') !== 'mkdir:/d:true:448|chmod:/d:448') return false;

    const events2: OpEvent[] = [];
    const fs2 = createFsFromOps(
      makeOps(events2, {
        chmod: async () => {
          throw new Error('readonly');
        },
      }),
    );
    await fs2.mkdir('/d');
    if (events2.length !== 1) return false;

    const events3: OpEvent[] = [];
    const fs3 = createFsFromOps(
      makeOps(events3, {
        mkdir: async () => {
          throw new Error('mkdir failed');
        },
      }),
    );
    let threw = false;
    try {
      await fs3.mkdir('/d');
    } catch {
      threw = true;
    }
    return threw;
  }
  if (id === 'chmod_if_exists') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(makeOps(events));
    await fs.chmodIfExists('/f', 384);
    if (events.join('|') !== 'stat:/f|chmod:/f:384') return false;

    const eventsMissing: OpEvent[] = [];
    const missing = createFsFromOps(
      makeOps(eventsMissing, {
        stat: async () => {
          throw new Error('ENOENT');
        },
      }),
    );
    await missing.chmodIfExists('/missing', 384);
    if (eventsMissing.length !== 0) return false;

    const eventsChmodFail: OpEvent[] = [];
    const chmodFail = createFsFromOps(
      makeOps(eventsChmodFail, {
        chmod: async () => {
          throw new Error('nope');
        },
      }),
    );
    await chmodFail.chmodIfExists('/f', 384);
    return eventsChmodFail.join('|') === 'stat:/f';
  }
  if (id === 'size_and_fallbacks') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(makeOps(events));
    if ((await fs.size('/f')) !== 42) return false;
    const failing = createFsFromOps(
      makeOps([], {
        stat: async () => {
          throw new Error('missing');
        },
      }),
    );
    if ((await failing.size('/missing')) !== 0) return false;
    if ((await fs.exists('/present')) !== true) return false;
    const absent = createFsFromOps(
      makeOps([], {
        access: async () => {
          throw new Error('ENOENT');
        },
      }),
    );
    if ((await absent.exists('/absent')) !== false) return false;
    if ((await fs.list('/dir')).join(',') !== 'a,b') return false;
    const unreadable = createFsFromOps(
      makeOps([], {
        readdir: async () => {
          throw new Error('EACCES');
        },
      }),
    );
    return (await unreadable.list('/dir')).length === 0;
  }
  if (id === 'remove_exclusive') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(makeOps(events));
    await fs.remove('/tmp/x');
    if (events[0] !== 'rm:/tmp/x:true') return false;
    events.length = 0;
    const created = await fs.createExclusive('/a/new.txt', 'content');
    if (!created) return false;
    if (
      events.join('|') !== 'mkdir:/a:true:448|open:/a/new.txt:wx:384|handle-write:content:utf8|handle-close'
    ) {
      return false;
    }
    return true;
  }
  if (id === 'exclusive_errors') {
    const events: OpEvent[] = [];
    const eexist = createFsFromOps(
      makeOps(events, {
        open: async () => {
          events.push('open');
          throw { code: 'EEXIST' };
        },
      }),
    );
    if ((await eexist.createExclusive('/a/b', 'x')) !== false) return false;
    if (events.join('|') !== 'mkdir:/a:true:448|open') return false;

    const other = createFsFromOps(
      makeOps([], {
        open: async () => {
          throw { code: 'EACCES' };
        },
      }),
    );
    let rethrew = false;
    try {
      await other.createExclusive('/a/b', 'x');
    } catch (error) {
      rethrew = (error as { code?: string }).code === 'EACCES';
    }
    if (!rethrew) return false;

    const writeEvents: OpEvent[] = [];
    const writeFail = createFsFromOps(
      makeOps(writeEvents, {
        open: async () => ({
          read: async () => ({ bytesRead: 0 }),
          write: async () => ({ bytesWritten: 0 }),
          writeFile: async () => {
            writeEvents.push('write-fail');
            throw new Error('disk-full');
          },
          stat: async () => ({
            isDirectory: () => false,
            isFile: () => true,
            isSymbolicLink: () => false,
            size: 0,
            mtimeMs: 0,
          }),
          sync: async () => {},
          close: async () => {
            writeEvents.push('close');
          },
        }),
      }),
    );
    let writeThrew = false;
    try {
      await writeFail.createExclusive('/a/b', 'x');
    } catch (error) {
      writeThrew = (error as Error).message === 'disk-full';
    }
    if (!writeThrew) return false;
    return writeEvents.join('|') === 'mkdir:/a:true:448|write-fail|close';
  }
  if (id === 'exists_and_list') {
    const fs = createFsFromOps(makeOps([]));
    if ((await fs.exists('/x')) !== true) return false;
    if ((await fs.list('/x')).join('|') !== 'a|b') return false;
    return true;
  }
  if (id === 'read_lines_delegate') {
    const events: OpEvent[] = [];
    const fs = createFsFromOps(makeOps(events));
    const seen: string[] = [];
    for await (const line of fs.readLines('/a/b')) seen.push(line);
    return seen.join('|') === 'l1|l2' && events.join('|') === 'readlines:/a/b';
  }
  return false;
};

export const checkPlatformFsCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const platformFsCasesHold = () => lastCase === 'none' || caseHolds;
