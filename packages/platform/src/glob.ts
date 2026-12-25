/**
 * Portable glob matching helpers for host and policy code.
 *
 * `*` matches any run of characters and `?` matches one character; patterns are
 * anchored. On Bun the flat-string fast path uses `Bun.Glob` with the same
 * fallback contract as the runtime policy compiler, while other hosts fall back
 * to a safe RegExp compiler.
 */
export interface GlobMatcher {
  test(value: string): boolean;
}

const GLOB_SPECIAL = /[\\^$.*+?()[\]{}|]/g;

/** Compile the canonical `*`/`?` glob contract into an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  const source = [...glob]
    .map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(GLOB_SPECIAL, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`);
}

const SAFE_BUN_GLOB_PATTERN = /^[A-Za-z0-9 _.,:;=+@%#&$|<>'"/?-]+$/;
const SAFE_BUN_GLOB_VALUE = /^[A-Za-z0-9 _.,:;=+@%#&$|<>'"-]+$/;

function escapeBunGlobLiterals(glob: string): string {
  return [...glob].map((ch) => (ch === '*' || ch === '?' ? ch : `\\${ch}`)).join('');
}

/** Compile a glob pattern once for repeated `test(value)` calls. */
export function createGlobMatcher(pattern: string): GlobMatcher {
  const regex = globToRegExp(pattern);
  if (typeof Bun === 'undefined' || !SAFE_BUN_GLOB_PATTERN.test(pattern)) {
    return { test: (value) => regex.test(value) };
  }
  const bunGlob = new Bun.Glob(escapeBunGlobLiterals(pattern));
  return {
    test: (value) => (SAFE_BUN_GLOB_VALUE.test(value) ? bunGlob.match(value) : regex.test(value)),
  };
}
