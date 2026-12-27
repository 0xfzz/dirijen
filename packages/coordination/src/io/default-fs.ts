import { randomId, readJsonFileSync, writeJsonAtomic } from '@dirijen/platform';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from '@dirijen/platform/fs';
import type { CoordinationFsPort } from '../io-ports.ts';

function parentDirectory(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '');
  const separator = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (separator < 0) return '.';
  if (separator === 0) return normalized.slice(0, 1);
  const prefix = normalized.slice(0, separator);
  return /^[A-Za-z]:$/.test(prefix) ? `${prefix}\\` : prefix;
}

export const defaultCoordinationFs: CoordinationFsPort = {
  existsSync: (path) => existsSync(path),
  readFileSync: (path, encoding = 'utf8') => readFileSync(path, encoding),
  readFileSafe: (path, maxBytes) => {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(path, flags);
    try {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`not a regular file: ${path}`);
      }
      if (info.size > maxBytes) {
        throw new Error(`file exceeds ${maxBytes} bytes: ${path}`);
      }
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  },
  writeAtomic: (path, content) => {
    const temp = `${path}.tmp-${randomId()}`;
    writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, path);
  },
  removeDir: (path) => rmSync(path, { recursive: true, force: true }),
  readdirSync: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return null;
    }
  },
  lstatSync: (path) => {
    try {
      const info = lstatSync(path);
      return {
        isSymbolicLink: info.isSymbolicLink(),
        isDirectory: info.isDirectory(),
        isFile: info.isFile(),
      };
    } catch {
      return null;
    }
  },
  writeFileSync: (path, data, options) => {
    if (typeof options === 'string' || options === undefined) {
      writeFileSync(path, data, 'utf8');
    } else {
      writeFileSync(path, data, {
        encoding: 'utf8',
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    }
  },
  mkdirSync: (path, options) =>
    mkdirSync(path, {
      recursive: options?.recursive ?? false,
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    }),
  copyFileSync: (source, destination) => copyFileSync(source, destination),
  rmSync: (path, options) =>
    rmSync(path, {
      recursive: options?.recursive ?? false,
      force: options?.force ?? false,
    }),
  chmodSync: (path, mode) => chmodSync(path, mode),
  renameSync: (oldPath, newPath) => renameSync(oldPath, newPath),
  unlinkSync: (path) => unlinkSync(path),
  createExclusiveSync: (path, contents) => {
    mkdirSync(parentDirectory(path), { recursive: true, mode: 0o700 });
    const options = { encoding: 'utf8' as const, mode: 0o600, flag: 'wx' as const };
    try {
      writeFileSync(path, contents, options);
      return true;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
        return false;
      }
      throw error;
    }
  },
  readJsonFileSync: (path) => readJsonFileSync(path),
  writeJsonAtomic: (path, value) => writeJsonAtomic(path, value),
};
