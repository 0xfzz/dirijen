/**
 * The single OS filesystem binding.
 *
 * Production source imports filesystem operations from `@dirijen/platform/fs`
 * instead of `node:fs` directly, keeping the OS boundary swappable and making
 * the "no filesystem imports outside platform" guard meaningful. Callers that
 * need test injection should prefer an injected `AdapterCtx['fs']` port.
 */

export type { Dirent, Stats } from 'node:fs';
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
