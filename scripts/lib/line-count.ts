/**
 * Core file-size guard logic and baseline parsing.
 *
 * The guard keeps production source files at or below the line ceiling while
 * ratcheting pre-existing oversized files and over-budget directories through
 * a baseline of maximum allowed line counts. Baseline entries may only shrink:
 * growth past a recorded ceiling fails, and a removed allowlist entry is
 * tolerated as reduced debt.
 */

import { readFile } from 'node:fs/promises';
import { join, posix, relative } from 'node:path';
import { readDirectory } from './repo-files.ts';

export const LINE_LIMIT = 700;
export const DIRECTORY_BUDGET = 6000;

export interface LineCountBaseline {
  readonly files: Readonly<Record<string, number>>;
  readonly directories: Readonly<Record<string, number>>;
}

export interface LineCountGuardInput {
  readonly sources: Readonly<Record<string, string>>;
  readonly allowlist: ReadonlySet<string> | readonly string[];
  readonly directoryAllowlist: ReadonlySet<string> | readonly string[];
  readonly baseline: LineCountBaseline;
  readonly limit?: number;
  readonly directoryBudget?: number;
}

export interface LineCountGuardResult {
  readonly findings: readonly string[];
  readonly stale: readonly string[];
  readonly checkedFiles: number;
  readonly directoryTotals: Readonly<Record<string, number>>;
}

const SOURCE_SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'test',
  'tests',
  'bench',
  'benches',
  'formal',
  'scripts',
  'docs',
  'examples',
  'fixtures',
  '__fixtures__',
  '.state',
  '.git',
]);

const SCRIPT_SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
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

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/');
}

export function countLines(text: string): number {
  return text.split('\n').length;
}

function toAllowlistSet(entries: ReadonlySet<string> | readonly string[]): Set<string> {
  return new Set([...entries].map(normalizePath));
}

export function evaluateLineCounts(input: LineCountGuardInput): LineCountGuardResult {
  const limit = input.limit ?? LINE_LIMIT;
  const directoryBudget = input.directoryBudget ?? DIRECTORY_BUDGET;
  const allowlist = toAllowlistSet(input.allowlist);
  const directoryAllowlist = toAllowlistSet(input.directoryAllowlist);
  const findings: string[] = [];
  const stale: string[] = [];
  const checked = new Set<string>();
  const directoryTotals = new Map<string, number>();

  const entries = Object.entries(input.sources).sort(([a], [b]) => a.localeCompare(b));
  for (const [rawRel, text] of entries) {
    const rel = normalizePath(rawRel);
    if (checked.has(rel)) continue;
    checked.add(rel);
    const count = countLines(text);
    if (count > limit) {
      if (!allowlist.has(rel)) {
        findings.push(`${rel}: ${count} lines (limit ${limit})`);
      } else {
        const ceiling = input.baseline.files[rel];
        if (ceiling === undefined) {
          findings.push(`${rel}: ${count} lines (allowlisted but missing from baseline)`);
        } else if (count > ceiling) {
          findings.push(`${rel}: ${count} lines (exceeds baseline ceiling ${ceiling})`);
        }
      }
    } else if (allowlist.has(rel)) {
      stale.push(`${rel}: ${count} lines (no longer exceeds ${limit})`);
    }
    if (rel.startsWith('packages/') || rel.startsWith('plugins/')) {
      if (rel.includes('/src/')) {
        const dir = posix.dirname(rel);
        directoryTotals.set(dir, (directoryTotals.get(dir) ?? 0) + count);
      }
    }
  }

  for (const rel of allowlist) {
    if (!checked.has(rel)) stale.push(`${rel}: missing from scanned sources`);
  }

  const sortedDirectories = [...directoryTotals].sort(([a], [b]) => a.localeCompare(b));
  for (const [dir, total] of sortedDirectories) {
    if (total > directoryBudget) {
      if (!directoryAllowlist.has(dir)) {
        findings.push(`${dir}/: ${total} total lines (directory budget ${directoryBudget})`);
      } else {
        const ceiling = input.baseline.directories[dir];
        if (ceiling === undefined) {
          findings.push(`${dir}/: ${total} total lines (directory allowlisted but missing from baseline)`);
        } else if (total > ceiling) {
          findings.push(`${dir}/: ${total} total lines (exceeds directory baseline ceiling ${ceiling})`);
        }
      }
    } else if (directoryAllowlist.has(dir)) {
      stale.push(`${dir}/: ${total} total lines (under directory budget ${directoryBudget})`);
    }
  }
  for (const dir of directoryAllowlist) {
    if (!directoryTotals.has(dir)) stale.push(`${dir}/: missing from scanned sources`);
  }

  findings.sort();
  stale.sort();
  return {
    findings,
    stale,
    checkedFiles: checked.size,
    directoryTotals: Object.fromEntries(sortedDirectories),
  };
}

function parseCeilingMap(value: unknown, field: string): Record<string, number> {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`line-count baseline field "${field}" must be an object`);
  }
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
      throw new Error(`line-count baseline entry ${field}.${key} must be a positive integer`);
    }
    result[normalizePath(key)] = raw;
  }
  return result;
}

export function parseLineCountBaseline(raw: unknown): LineCountBaseline {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('line-count baseline must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  return {
    files: parseCeilingMap(record['files'], 'files'),
    directories: parseCeilingMap(record['directories'], 'directories'),
  };
}

export async function loadLineCountBaselineFile(path: string): Promise<LineCountBaseline> {
  return parseLineCountBaseline(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

function isSourceFile(root: string, path: string): boolean {
  const segments = normalizePath(relative(root, path)).split('/');
  segments.pop();
  return segments.includes('src');
}

async function walkSourceDirectory(root: string, dir: string, out: string[]): Promise<void> {
  for (const entry of await readDirectory(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SOURCE_SKIP_DIRECTORIES.has(entry.name)) await walkSourceDirectory(root, path, out);
    } else if (entry.isFile() && /\.(ts|tsx|mjs)$/.test(entry.name) && isSourceFile(root, path)) {
      out.push(path);
    }
  }
}

async function walkScriptDirectory(dir: string, out: string[]): Promise<void> {
  for (const entry of await readDirectory(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SCRIPT_SKIP_DIRECTORIES.has(entry.name)) await walkScriptDirectory(path, out);
    } else if (entry.isFile() && /\.(ts|mjs)$/.test(entry.name)) {
      out.push(path);
    }
  }
}

/**
 * Collect production sources: package/plugin `src` TypeScript/TSX/MJS, the web
 * server entry, package/plugin build entries, and package/plugin/root scripts.
 */
export async function collectLineCountFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    await walkSourceDirectory(root, join(root, top), files);
  }
  const serverEntry = join(root, 'packages', 'web', 'server.ts');
  try {
    await readFile(serverEntry, 'utf8');
    files.push(serverEntry);
  } catch {
    // The web server entry is optional in fixture roots.
  }
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(root, top))) {
      if (!entry.isDirectory()) continue;
      const packageRoot = join(root, top, entry.name);
      for (const candidate of [join(packageRoot, 'build.mjs'), join(packageRoot, 'template', 'build.mjs')]) {
        try {
          await readFile(candidate, 'utf8');
          files.push(candidate);
        } catch {
          // Optional build entry not present.
        }
      }
      await walkScriptDirectory(join(packageRoot, 'scripts'), files);
    }
  }
  await walkScriptDirectory(join(root, 'scripts'), files);
  return [...new Set(files)].sort();
}
