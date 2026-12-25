/**
 * Core platform/import-boundary scanning, baseline comparison, and source
 * collection shared by `scripts/check-platform-boundary.ts`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { stripSourceComments } from './source.ts';

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'coverage',
  'test',
  'tests',
  'bench',
  'benches',
  'scripts',
  'docs',
  'examples',
  'formal',
  'fixtures',
  '__fixtures__',
  '.state',
  '.git',
]);

const BUILTIN_ROOTS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'sea',
  'sqlite',
  'stream',
  'string_decoder',
  'test',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]);

const DOM_GLOBALS = [
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'getComputedStyle',
  'ResizeObserver',
  'MutationObserver',
  'IntersectionObserver',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'matchMedia',
  'CustomEvent',
  'DOMParser',
  'HTMLElement',
  'HTMLCanvasElement',
  'HTMLImageElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
] as const;

const DOM_GLOBAL_PATTERN = new RegExp(`(?<![\\w$.])(?:${DOM_GLOBALS.join('|')})(?![\\w$])`, 'g');
const WINDOW_GLOBAL_PATTERN =
  /(?<![\w$.])(?:typeof\s+window\b|window\.(?:addEventListener|removeEventListener|dispatchEvent|location|history|document|navigator|localStorage|sessionStorage|matchMedia|requestAnimationFrame|cancelAnimationFrame|innerWidth|innerHeight|outerWidth|outerHeight|devicePixelRatio|visualViewport|getComputedStyle|setTimeout|clearTimeout|setInterval|clearInterval|scrollX|scrollY|scrollTo|open|close|focus|blur|alert|confirm|prompt|CSS)\b)/g;
const NEW_IMAGE_PATTERN = /(?<![\w$.])new\s+Image\b/g;
const BUN_PATTERN = /\bBun(?:\.[A-Za-z_$][\w$]*)?/g;
const GLOBAL_THIS_PATTERN = /\bglobalThis\b/g;
const FETCH_PATTERN = /(?<![\w$.])fetch\s*\(/g;
const AMBIENT_TIME_PATTERN = /\bDate\.now\s*\(|\bMath\.random\s*\(|\bnew\s+Date\b/g;
const IMPORT_PATTERN = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

export type BoundaryRule =
  | 'node-import'
  | 'bun-api'
  | 'global-access'
  | 'dom-global'
  | 'raw-fetch'
  | 'ambient-time';

export interface BoundaryFinding {
  readonly rule: BoundaryRule;
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

export type BoundaryCounts = Readonly<Record<string, number>>;
export type BoundaryFileBaseline = Readonly<Record<string, BoundaryCounts>>;
export type BoundaryRuleBaseline = Readonly<Record<string, BoundaryFileBaseline>>;
export type BoundaryBaseline = Readonly<Partial<Record<BoundaryRule, BoundaryRuleBaseline>>>;

export interface BoundaryFailure {
  readonly rule: BoundaryRule;
  readonly file: string;
  readonly detail: string;
  readonly count: number;
  readonly allowed: number;
  readonly lines: readonly number[];
}

export interface BoundaryComparison {
  readonly failures: readonly BoundaryFailure[];
  readonly legacyCount: number;
  readonly baselineEntries: number;
  readonly reducedEntries: number;
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineAt(lineStarts: readonly number[], index: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  let result = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((lineStarts[mid] ?? 0) <= index) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result + 1;
}

function isPlatformPath(file: string): boolean {
  return file.startsWith('packages/platform/');
}

function isDevPath(file: string): boolean {
  return file.startsWith('packages/web-sdk/src/dev/');
}

function isPluginUiPath(file: string): boolean {
  const match = /^plugins\/[^/]+\/src\/(.+)$/.exec(file);
  if (match === null) return false;
  const inner = match[1] ?? '';
  if (/\.(?:tsx|jsx)$/.test(inner)) return true;
  if (!/\.(?:ts|js|mts|cts|mjs|cjs)$/.test(inner)) return false;
  const base = inner.slice(inner.lastIndexOf('/') + 1);
  return /(?:^use-|view|stage|canvas|renderer|backdrop|dialog|mirror|annotation|client|ui)/i.test(base);
}

function isUiBoundary(file: string): boolean {
  return (
    file.startsWith('packages/web/src/client/') ||
    file.startsWith('packages/web-sdk/src/client/') ||
    file.startsWith('packages/web-sdk/src/ui/') ||
    file.startsWith('packages/plugin-annotation/src/') ||
    isPluginUiPath(file)
  );
}

function isHttpBoundary(file: string): boolean {
  return file === 'packages/web/src/server/http-server.ts';
}

function isBunBoundary(file: string): boolean {
  return isPlatformPath(file) || isDevPath(file) || isHttpBoundary(file);
}

function isGlobalBoundary(file: string): boolean {
  return isBunBoundary(file) || isUiBoundary(file);
}

function isFetchBoundary(file: string): boolean {
  return isDevPath(file) || isUiBoundary(file);
}

function isDomainPath(file: string): boolean {
  return (
    file.startsWith('packages/runtime/src/') ||
    file.startsWith('packages/coordination/src/') ||
    file.startsWith('packages/acp/src/') ||
    file.startsWith('packages/exec/src/') ||
    file.startsWith('packages/harness-kit/src/') ||
    file.startsWith('packages/protocol/src/') ||
    /^packages\/adapter-[^/]+\/src\//.test(file) ||
    file.startsWith('packages/plugin-annotation/src/') ||
    file.startsWith('packages/web/src/server/') ||
    file.startsWith('packages/web-sdk/src/shared/') ||
    file.startsWith('packages/web-sdk/src/contracts/') ||
    file.startsWith('packages/web-sdk/src/plugins/') ||
    file.startsWith('packages/web-sdk/src/server/')
  );
}

/** Explicit port adapters that own the package's only ambient Date/random calls. */
const AMBIENT_TIME_ADAPTERS = new Set([
  'packages/plugin-annotation/src/dom-ports.ts',
  'packages/plugin-annotation/src/timestamp.ts',
]);

function isAmbientTimeAdapter(file: string): boolean {
  return AMBIENT_TIME_ADAPTERS.has(file);
}

function isRuntimeBuiltin(specifier: string): boolean {
  if (specifier.startsWith('node:') || specifier.startsWith('bun:')) return true;
  if (specifier === 'bun') return true;
  const root = specifier.split('/')[0] ?? '';
  return BUILTIN_ROOTS.has(root);
}

function previousWord(source: string, index: number): string {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(source[cursor] ?? '')) cursor -= 1;
  const end = cursor + 1;
  while (cursor >= 0 && /[A-Za-z0-9_$]/.test(source[cursor] ?? '')) cursor -= 1;
  return source.slice(cursor + 1, end);
}

function closingParen(source: string, openParen: number): number {
  let depth = 0;
  for (let i = openParen; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isFetchDeclaration(source: string, matchIndex: number): boolean {
  const word = previousWord(source, matchIndex);
  if (word === 'async' || word === 'function') return true;
  const openParen = source.indexOf('(', matchIndex);
  if (openParen === -1) return false;
  const closeParen = closingParen(source, openParen);
  if (closeParen === -1) return false;
  let cursor = closeParen + 1;
  while (cursor < source.length && /\s/.test(source[cursor] ?? '')) cursor += 1;
  const next = source[cursor];
  return next === ':' || next === '{';
}

function scanSource(file: string, source: string): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  const lineStarts = buildLineStarts(source);
  const commentFree = stripSourceComments(source);
  const codeOnly = stripSourceComments(source, { maskStrings: true });

  if (!isPlatformPath(file) && !isDevPath(file)) {
    for (const match of commentFree.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1] ?? '';
      if (!isRuntimeBuiltin(specifier)) continue;
      findings.push({
        rule: 'node-import',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: specifier,
      });
    }
  }

  if (!isBunBoundary(file)) {
    for (const match of codeOnly.matchAll(BUN_PATTERN)) {
      findings.push({
        rule: 'bun-api',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: match[0],
      });
    }
  }

  if (!isGlobalBoundary(file)) {
    for (const match of codeOnly.matchAll(GLOBAL_THIS_PATTERN)) {
      findings.push({
        rule: 'global-access',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: 'globalThis',
      });
    }
  }

  if (!isUiBoundary(file)) {
    for (const match of codeOnly.matchAll(DOM_GLOBAL_PATTERN)) {
      findings.push({
        rule: 'dom-global',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: match[0],
      });
    }
    for (const match of codeOnly.matchAll(WINDOW_GLOBAL_PATTERN)) {
      findings.push({
        rule: 'dom-global',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: 'window',
      });
    }
    for (const match of codeOnly.matchAll(NEW_IMAGE_PATTERN)) {
      findings.push({
        rule: 'dom-global',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: 'new Image',
      });
    }
  }

  if (!isFetchBoundary(file)) {
    for (const match of codeOnly.matchAll(FETCH_PATTERN)) {
      if (isFetchDeclaration(codeOnly, match.index ?? 0)) continue;
      findings.push({
        rule: 'raw-fetch',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail: 'fetch',
      });
    }
  }

  if (isDomainPath(file) && !isAmbientTimeAdapter(file)) {
    for (const match of codeOnly.matchAll(AMBIENT_TIME_PATTERN)) {
      const raw = match[0];
      const detail = raw.startsWith('Date.now')
        ? 'Date.now'
        : raw.startsWith('Math.random')
          ? 'Math.random'
          : 'new Date';
      findings.push({
        rule: 'ambient-time',
        file,
        line: lineAt(lineStarts, match.index ?? 0),
        detail,
      });
    }
  }

  return findings;
}

/** Scan an in-memory file map (used by the self-test and future fixture tests). */
export function scanPlatformBoundaryFiles(files: Readonly<Record<string, string>>): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  for (const [file, source] of Object.entries(files)) {
    findings.push(...scanSource(file.replace(/\\/g, '/'), source));
  }
  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.rule.localeCompare(b.rule) ||
      a.detail.localeCompare(b.detail),
  );
}

function countFindings(
  findings: readonly BoundaryFinding[],
): Map<BoundaryRule, Map<string, Map<string, { count: number; lines: number[] }>>> {
  const counts = new Map<BoundaryRule, Map<string, Map<string, { count: number; lines: number[] }>>>();
  for (const finding of findings) {
    let byFile = counts.get(finding.rule);
    if (byFile === undefined) {
      byFile = new Map();
      counts.set(finding.rule, byFile);
    }
    let byDetail = byFile.get(finding.file);
    if (byDetail === undefined) {
      byDetail = new Map();
      byFile.set(finding.file, byDetail);
    }
    const existing = byDetail.get(finding.detail);
    if (existing === undefined) byDetail.set(finding.detail, { count: 1, lines: [finding.line] });
    else {
      existing.count += 1;
      existing.lines.push(finding.line);
    }
  }
  return counts;
}

export function compareWithBaseline(
  findings: readonly BoundaryFinding[],
  baseline: BoundaryBaseline,
): BoundaryComparison {
  const failures: BoundaryFailure[] = [];
  const counts = countFindings(findings);

  for (const [rule, byFile] of counts) {
    for (const [file, byDetail] of byFile) {
      for (const [detail, entry] of byDetail) {
        const allowed = baseline[rule]?.[file]?.[detail] ?? 0;
        if (entry.count > allowed) {
          failures.push({
            rule,
            file,
            detail,
            count: entry.count,
            allowed,
            lines: [...entry.lines].sort((a, b) => a - b),
          });
        }
      }
    }
  }

  let baselineEntries = 0;
  let reducedEntries = 0;
  for (const [rule, byFile] of Object.entries(baseline) as [
    BoundaryRule,
    Readonly<Record<string, Readonly<Record<string, number>>>> | undefined,
  ][]) {
    if (byFile === undefined) continue;
    for (const [file, byDetail] of Object.entries(byFile)) {
      for (const [detail, maxCount] of Object.entries(byDetail)) {
        if (!Number.isFinite(maxCount) || maxCount <= 0) continue;
        baselineEntries += 1;
        const current = counts.get(rule)?.get(file)?.get(detail)?.count ?? 0;
        if (current < maxCount) reducedEntries += 1;
      }
    }
  }

  failures.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.detail.localeCompare(b.detail),
  );
  return {
    failures,
    legacyCount: findings.length,
    baselineEntries,
    reducedEntries,
  };
}

export function baselineFromFindings(findings: readonly BoundaryFinding[]): BoundaryBaseline {
  const counts = countFindings(findings);
  const out: Partial<Record<BoundaryRule, Record<string, Record<string, number>>>> = {};
  for (const [rule, byFile] of counts) {
    const fileMap: Record<string, Record<string, number>> = {};
    for (const [file, byDetail] of byFile) {
      const detailMap: Record<string, number> = {};
      for (const [detail, entry] of byDetail) detailMap[detail] = entry.count;
      fileMap[file] = detailMap;
    }
    out[rule] = fileMap;
  }
  return out;
}

export function serializeBaseline(findings: readonly BoundaryFinding[]): string {
  const baseline = baselineFromFindings(findings);
  const sortedRules = Object.keys(baseline).sort() as BoundaryRule[];
  const out: Record<string, Record<string, Record<string, number>>> = {};
  for (const rule of sortedRules) {
    const byFile = baseline[rule];
    if (byFile === undefined) continue;
    const fileOut: Record<string, Record<string, number>> = {};
    for (const file of Object.keys(byFile).sort()) {
      const byDetail = byFile[file];
      if (byDetail === undefined) continue;
      const detailOut: Record<string, number> = {};
      for (const detail of Object.keys(byDetail).sort()) detailOut[detail] = byDetail[detail] ?? 0;
      fileOut[file] = detailOut;
    }
    out[rule] = fileOut;
  }
  return `${JSON.stringify(
    {
      version: 1,
      note: 'Ratchet baseline of pre-existing platform-boundary violations. New files/rules/details/counts fail; removals are tolerated.',
      allowed: out,
    },
    null,
    2,
  )}\n`;
}

async function walkSource(directory: string, out: string[]): Promise<void> {
  let entries: Awaited<ReturnType<typeof readdir>>;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry.name)) await walkSource(path, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
      if (!/\.(?:test|spec)\./.test(entry.name)) out.push(path);
    }
  }
}

export async function collectSourceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    const entries = await readdir(join(root, top), { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      await walkSource(join(root, top, entry.name, 'src'), files);
    }
  }
  const webServer = join(root, 'packages', 'web', 'server.ts');
  files.push(webServer);
  return [...new Set(files.map((file) => relative(root, file).replace(/\\/g, '/')))].sort();
}

export async function loadSources(root: string, files: readonly string[]): Promise<Record<string, string>> {
  const pairs = await Promise.all(
    files.map(async (file) => {
      try {
        return [file, await readFile(join(root, file), 'utf8')] as const;
      } catch {
        return null;
      }
    }),
  );
  const sources: Record<string, string> = {};
  for (const pair of pairs) {
    if (pair !== null) sources[pair[0]] = pair[1];
  }
  return sources;
}

export async function loadBaseline(baselinePath: string): Promise<BoundaryBaseline> {
  const raw = JSON.parse(await readFile(baselinePath, 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null) throw new Error('baseline must be a JSON object');
  const allowed = (raw as { allowed?: unknown }).allowed;
  if (typeof allowed !== 'object' || allowed === null) {
    throw new Error('baseline must contain an "allowed" object');
  }
  return allowed as BoundaryBaseline;
}
