/** Helpers that let one test run on both POSIX and Windows. */
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';

/** `D:\mem\work` -> `/mem/work`, so an in-memory fake keyed on POSIX paths also serves Windows. */
export const posixKey = (path: string): string => path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/');

type Method = (...args: unknown[]) => unknown;

/** Hand every method of an in-memory fake a POSIX first path (and second, for `rename`). */
export function withPosixPaths<T extends object>(fake: T): T {
  const wrapped = Object.entries(fake).map(([name, method]: [string, Method]) => {
    const isPath = (index: number): boolean => index === 0 || (index === 1 && name === 'rename');
    return [
      name,
      (...args: unknown[]) => method(...args.map((a, i) => (isPath(i) ? posixKey(String(a)) : a))),
    ];
  });
  return Object.fromEntries(wrapped) as T;
}

/** Windows has no POSIX permission bits, so owner-only modes are asserted on POSIX. */
export async function assertMode(path: string, mode: number): Promise<void> {
  if (process.platform === 'win32') return;
  assert.equal((await stat(path)).mode & 0o777, mode);
}
