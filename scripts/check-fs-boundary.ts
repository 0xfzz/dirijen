/**
 * Filesystem boundary guard.
 *
 * Production source must import OS filesystem operations from the platform
 * binding (`@dirijen/platform/fs`) rather than `node:fs` / `fs` directly. This
 * keeps the OS seam in one package and prevents host, adapter, and plugin code
 * from silently bypassing it.
 *
 * Tests, benchmarks, build scripts, and platform itself are intentionally
 * outside this source scan.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const FS_SPECIFIERS = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);

interface Finding {
  file: string;
  line: number;
  specifier: string;
}

async function walkSource(dir: string, skip: ReadonlySet<string>): Promise<string[]> {
  let entries: Awaited<ReturnType<typeof readdir>>;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) return [];
        return walkSource(path, skip);
      }
      return entry.isFile() && SOURCE_EXTENSIONS.test(entry.name) ? [path] : [];
    }),
  );
  return nested.flat();
}

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'normal' | 'single' | 'double' | 'template' | 'line' | 'block' = 'normal';
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (state === 'normal') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'template';
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'normal';
        out += '\n';
      } else out += ' ';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        out += '  ';
        i += 2;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    out += ch;
    if (ch === '\\') {
      const escaped = source[i + 1];
      if (escaped !== undefined) {
        out += escaped;
        i += 2;
        continue;
      }
    }
    if (
      (state === 'single' && ch === "'") ||
      (state === 'double' && ch === '"') ||
      (state === 'template' && ch === '`')
    ) {
      state = 'normal';
    }
    i += 1;
  }
  return out;
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

async function main(): Promise<void> {
  const skip = new Set(['node_modules', 'dist', 'coverage', 'test', 'tests', 'bench', 'scripts', 'docs', 'examples', '.state']);
  const files: string[] = [];
  for (const root of ['packages', 'plugins']) {
    const entries = await readdir(join(ROOT, root), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (root === 'packages' && entry.name === 'platform') continue;
      files.push(...(await walkSource(join(ROOT, root, entry.name, 'src'), skip)));
    }
  }
  const webServer = join(ROOT, 'packages', 'web', 'server.ts');
  if (SOURCE_EXTENSIONS.test(webServer)) files.push(webServer);

  const pattern = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g;
  const findings: Finding[] = [];
  for (const file of files) {
    const source = stripComments(await readFile(file, 'utf8'));
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] ?? '';
      if (!FS_SPECIFIERS.has(specifier)) continue;
      findings.push({
        file: relative(ROOT, file),
        line: lineAt(source, match.index ?? 0),
        specifier,
      });
    }
  }

  if (findings.length > 0) {
    console.error('Filesystem boundary violations (import from @dirijen/platform/fs instead):\n');
    for (const finding of findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
      console.error(`  - ${finding.file}:${finding.line}: ${finding.specifier}`);
    }
    process.exit(1);
  }
  console.log(`Filesystem boundary OK: ${files.length} production source files checked.`);
}

await main();
