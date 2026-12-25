/** Shared repo file-walking helpers for guard scripts. */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export const DEFAULT_SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'coverage',
  'test',
  'tests',
  'bench',
  'benches',
  'formal',
  'docs',
  'examples',
  'fixtures',
  '__fixtures__',
  '.state',
  '.git',
]);

export async function readDirectory(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

export async function walkSourceFiles(
  dir: string,
  out: string[],
  skipDirectories: ReadonlySet<string> = DEFAULT_SKIP_DIRECTORIES,
): Promise<void> {
  const entries = await readDirectory(dir);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirectories.has(entry.name)) await walkSourceFiles(path, out, skipDirectories);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
      if (!/\.(?:test|spec)\./.test(entry.name)) out.push(path);
    }
  }
}

/** Read a list of absolute paths into a repo-relative posix path -> source map. */
export async function loadSourceMap(root: string, files: readonly string[]): Promise<Record<string, string>> {
  const sources: Record<string, string> = {};
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, '/');
    try {
      sources[rel] = await readFile(file, 'utf8');
    } catch {
      // Optional or removed file.
    }
  }
  return sources;
}
