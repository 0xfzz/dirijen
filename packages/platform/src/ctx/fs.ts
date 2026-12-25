/**
 * The filesystem capability for `AdapterCtx`.
 *
 * The canonical `FileSystem` port lives in `@dirijen/protocol`; production uses
 * the single Node/Bun binding (`nodeFileSystem`) wrapped with the owner-only /
 * atomic capability policies, and tests can pass injected low-level ops through
 * `createFsFromOps` / `createFs`.
 */
import type { FileSystem } from '@dirijen/protocol';
import { writeFileAtomic } from '../atomic-write.ts';
import { nodeFileSystem } from '../fs.ts';
import { createFsFromOps, type FsOps } from './fs-core.ts';

export type { FsOps } from './fs-core.ts';

const nodeOps: FsOps = {
  readFile: ((path: string, encoding?: Parameters<typeof nodeFileSystem.readFile>[1]) =>
    encoding === undefined
      ? nodeFileSystem.readFile(path)
      : nodeFileSystem.readFile(path, encoding)) as FsOps['readFile'],
  writeFile: (path, data, options) => nodeFileSystem.writeFile(path, data, options),
  appendFile: (path, data, options) => nodeFileSystem.appendFile(path, data, options),
  readdir: ((path: string, options?: { readonly withFileTypes?: boolean }) =>
    options?.withFileTypes === true
      ? nodeFileSystem.readdir(path, { withFileTypes: true })
      : nodeFileSystem.readdir(path)) as FsOps['readdir'],
  stat: (path) => nodeFileSystem.stat(path),
  lstat: (path) => nodeFileSystem.lstat(path),
  realpath: (path) => nodeFileSystem.realpath(path),
  mkdir: (path, options) => nodeFileSystem.mkdir(path, options),
  mkdtemp: (prefix) => nodeFileSystem.mkdtemp(prefix),
  rename: (oldPath, newPath) => nodeFileSystem.rename(oldPath, newPath),
  cp: (source, destination, options) => nodeFileSystem.cp(source, destination, options),
  rm: (path, options) => nodeFileSystem.rm(path, options),
  unlink: (path) => nodeFileSystem.unlink(path),
  open: (path, flags, mode) => nodeFileSystem.open(path, flags, mode),
  chmod: (path, mode) => nodeFileSystem.chmod(path, mode),
  access: (path, mode) => nodeFileSystem.access(path, mode),
  existsSync: (path) => nodeFileSystem.existsSync(path),
  readFileSync: (path, encoding) => nodeFileSystem.readFileSync(path, encoding),
  readLines: (path) => nodeFileSystem.readLines(path),
  writeFileAtomic: (path, data) => writeFileAtomic(path, data, {}, nodeFileSystem),
};

export function createFs(ops: FsOps = nodeOps): FileSystem {
  return createFsFromOps(ops);
}
