/**
 * The filesystem capability.
 *
 * Every write is owner-only (state holds prompts, code and possibly secrets) and
 * whole-file writes are atomic, so a crash leaves the old file or the new one.
 */
import { createReadStream } from 'node:fs';
import { access, appendFile, chmod, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { AdapterCtx } from '@dirijen/protocol';
import { writeFileAtomic } from '../atomic-write.ts';
import { createFsFromOps, type FsOps } from './fs-core.ts';

export type { FsOps } from './fs-core.ts';

const nodeOps: FsOps = {
  readFile: (path, encoding) => readFile(path, encoding),
  writeFileAtomic: (path, data) => writeFileAtomic(path, data),
  appendFile: (path, data, opts) => appendFile(path, data, opts),
  mkdir: async (path, opts) => {
    await mkdir(path, opts);
  },
  chmod: (path, mode) => chmod(path, mode),
  stat: (path) => stat(path),
  rm: (path, opts) => rm(path, opts),
  open: async (path, flags, mode) => {
    const handle = await open(path, flags, mode);
    return {
      writeFile: (data, encoding) => handle.writeFile(data, encoding),
      close: () => handle.close(),
    };
  },
  access: (path) => access(path),
  readdir: (path) => readdir(path),
  readLines: async function* (path) {
    const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
    try {
      for await (const line of rl) yield line;
    } finally {
      rl.close();
    }
  },
};

export function createFs(ops: FsOps = nodeOps): AdapterCtx['fs'] {
  return createFsFromOps(ops);
}
