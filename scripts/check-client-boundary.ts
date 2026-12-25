/**
 * Client dependency-boundary guard.
 *
 * The browser client must depend on `@dirijen/web-sdk` (its shared contracts and
 * UI surface), never directly on server/runtime packages such as
 * `@dirijen/protocol`, `@dirijen/platform`, or `@dirijen/runtime`. Re-export
 * shared helpers from `@dirijen/web-sdk` instead of widening the client graph.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_ROOT = join(ROOT, 'packages', 'web', 'src', 'client');
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const FORBIDDEN = new Set([
  '@dirijen/protocol',
  '@dirijen/platform',
  '@dirijen/runtime',
  '@dirijen/harness-kit',
  '@dirijen/exec',
  '@dirijen/acp',
  '@dirijen/coordination',
]);

interface Finding {
  file: string;
  line: number;
  specifier: string;
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist'].includes(entry.name)) files.push(...(await walk(path)));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

export function scanClientBoundary(files: Readonly<Record<string, string>>): Finding[] {
  const findings: Finding[] = [];
  const pattern = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const [file, source] of Object.entries(files)) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] ?? '';
      const rootPackage = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
      if (!FORBIDDEN.has(rootPackage)) continue;
      findings.push({ file, line: lineAt(source, match.index ?? 0), specifier });
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

async function main(): Promise<void> {
  const files = await walk(CLIENT_ROOT);
  const sources: Record<string, string> = {};
  for (const file of files) {
    sources[relative(ROOT, file)] = await readFile(file, 'utf8');
  }
  const findings = scanClientBoundary(sources);
  if (findings.length > 0) {
    console.error('Client dependency boundary violations (import from @dirijen/web-sdk instead):\n');
    for (const finding of findings) {
      console.error(`  - ${finding.file}:${finding.line}: ${finding.specifier}`);
    }
    process.exit(1);
  }
  console.log(`Client dependency boundary OK: ${files.length} client source files checked.`);
}

if (import.meta.main) {
  await main();
}
