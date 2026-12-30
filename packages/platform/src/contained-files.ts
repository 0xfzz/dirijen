/**
 * File access confined to a root directory, for copying between checkouts whose
 * contents an agent may have written: no absolute or `..` paths, no `.git`, and no
 * symlink that leads out of the source or target root.
 */
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { sha256Hex } from './hash.ts';
import { pathInsideRoot } from './workspace-git-paths.ts';

export const DEFAULT_CONTAINED_FILE_MAX_BYTES = 100 * 1024 * 1024;

export type CopyRefusal =
  | 'unsafe_path'
  | 'source_escapes'
  | 'not_a_file'
  | 'too_large'
  | 'destination_escapes';

export type CopyOutcome =
  | { readonly status: 'copied'; readonly digest: string }
  | { readonly status: 'exists' }
  | { readonly status: 'refused'; readonly reason: CopyRefusal };

/** `path` as git printed it (relative to `base`, or already absolute), made absolute. */
export const resolveFrom = (base: string, path: string): string => resolve(base, path);

/** A repo-relative path with no way out of the repository or into its `.git`. */
export function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.includes('\0') || /^([\\/]|[A-Za-z]:)/.test(path)) return false;
  return path
    .split(/[\\/]/)
    .every((segment) => segment !== '' && segment !== '..' && segment.toLowerCase() !== '.git');
}

type Opened =
  | { readonly ok: true; readonly content: Buffer; readonly mode: number }
  | { readonly ok: false; readonly reason: CopyRefusal };

const refuse = (reason: CopyRefusal): CopyOutcome => ({ status: 'refused', reason });

/** Read the regular file `root/path` if it is still inside `root` after every link. */
async function readWithin(root: string, path: string, maxBytes: number): Promise<Opened> {
  if (!isSafeRelativePath(path)) return { ok: false, reason: 'unsafe_path' };
  const canonicalRoot = await realpath(root);
  const real = await realpath(join(canonicalRoot, path));
  if (!pathInsideRoot(canonicalRoot, real) || !isSafeRelativePath(relative(canonicalRoot, real))) {
    return { ok: false, reason: 'source_escapes' };
  }
  // O_NOFOLLOW closes the window where the resolved file is swapped for a link;
  // O_NONBLOCK keeps a FIFO from stalling the open.
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  const handle = await open(real, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, reason: 'not_a_file' };
    if (info.size > maxBytes) return { ok: false, reason: 'too_large' };
    return { ok: true, content: await handle.readFile(), mode: info.mode };
  } finally {
    await handle.close();
  }
}

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/**
 * Contents of the file at `root/path`; `null` when it does not exist. Throws when
 * the path or a link leads outside `root`, or the file is larger than `maxBytes`.
 */
export async function readContainedFile(
  root: string,
  path: string,
  maxBytes: number = DEFAULT_CONTAINED_FILE_MAX_BYTES,
): Promise<Buffer | null> {
  try {
    const opened = await readWithin(root, path, maxBytes);
    if (!opened.ok) throw new Error(`refusing to read '${path}': ${opened.reason}`);
    return opened.content;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The closest existing ancestor of `path`, resolved through links. */
async function realAncestor(path: string): Promise<string> {
  let current = dirname(path);
  for (;;) {
    const info = await lstat(current).catch(() => undefined);
    // A dangling link has an lstat but no realpath; let that rejection surface.
    if (info !== undefined) return realpath(current);
    current = dirname(current);
  }
}

async function ancestorInside(root: string, destination: string): Promise<boolean> {
  const real = await realAncestor(destination).catch(() => undefined);
  if (real === undefined) return false;
  if (real === root) return true;
  return pathInsideRoot(root, real) && !relative(root, real).split(sep).includes('.git');
}

export interface ContainedCopy {
  readonly sourceRoot: string;
  readonly targetRoot: string;
  /** Relative to both roots. */
  readonly path: string;
  readonly maxBytes?: number;
}

/** Copy one file between two roots without ever leaving either, never overwriting. */
export async function copyContainedFile(copy: ContainedCopy): Promise<CopyOutcome> {
  let source: Opened;
  try {
    source = await readWithin(copy.sourceRoot, copy.path, copy.maxBytes ?? DEFAULT_CONTAINED_FILE_MAX_BYTES);
  } catch {
    return refuse('not_a_file');
  }
  if (!source.ok) return refuse(source.reason);
  const targetRoot = await realpath(copy.targetRoot);
  const destination = join(targetRoot, copy.path);
  // Containment first: looking up the destination would follow a linked parent.
  if (!(await ancestorInside(targetRoot, destination))) return refuse('destination_escapes');
  if ((await lstat(destination).catch(() => undefined)) !== undefined) return { status: 'exists' };
  // A file where the source has a directory cannot be copied under.
  const made = await mkdir(dirname(destination), { recursive: true }).then(
    () => true,
    () => false,
  );
  if (!made) return refuse('not_a_file');
  if (!(await ancestorInside(targetRoot, destination))) return refuse('destination_escapes');
  // O_EXCL: never follow or overwrite anything already at the destination.
  const handle = await open(destination, 'wx', source.mode & 0o777);
  try {
    await handle.writeFile(source.content);
  } finally {
    await handle.close();
  }
  return { status: 'copied', digest: sha256Hex(source.content) };
}
