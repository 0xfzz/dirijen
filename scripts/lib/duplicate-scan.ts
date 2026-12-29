/**
 * Duplicate-helper and duplicated-block scanner for the repository guards.
 *
 * Uses the built-in lightweight tokenizer (no third-party dependency) to find:
 *   1. tracked helper names declared in multiple places (`isRecord`, `parseJson`,
 *      `escapeRegex`, ...);
 *   2. repeated function/arrow helper bodies across files;
 *   3. duplicated multi-line code blocks (~20 normalized lines / 120 tokens).
 *
 * Input is a repo-relative path -> source map so the same analyzer powers both
 * the real repository scan and the guard's inline self-test fixtures.
 */

import { type SourceToken, tokenize } from './tokenizer.ts';

export type DuplicateKind = 'named-helper' | 'helper-body' | 'block';

export interface DuplicateOccurrence {
  readonly file: string;
  readonly line: number;
  readonly endLine?: number;
  readonly name?: string;
}

export interface DuplicateCluster {
  readonly kind: DuplicateKind;
  /** Stable key within the kind (helper name or content hash). */
  readonly key: string;
  readonly label: string;
  readonly tokenCount?: number;
  readonly lineCount?: number;
  readonly occurrences: readonly DuplicateOccurrence[];
}

export const TRACKED_HELPER_NAMES = new Set([
  'isRecord',
  'parseJson',
  'escapeRegex',
  'escapeRegExp',
  'formatBytes',
  'formatFileSize',
]);

const HELPER_MIN_TOKENS = 24;
const BLOCK_LINES = 20;
const BLOCK_MIN_TOKENS = 120;

const B1 = 0x9e3779b1;
const B2 = 0x85ebca6b;

interface HelperDeclaration {
  readonly name: string;
  readonly line: number;
  readonly body: readonly string[];
  readonly isAsync: boolean;
}

interface NormalizedLine {
  readonly text: string;
  readonly line: number;
  readonly tokenCount: number;
  readonly hash: number;
}

interface TokenWindowOccurrence {
  readonly fileIndex: number;
  readonly start: number;
}

interface UnitInterval {
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
}

function fnv1a32(text: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hashText(text: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `${text.length}:${first.toString(16)}:${second.toString(16)}`;
}

function findMatching(
  tokens: readonly SourceToken[],
  openIndex: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i += 1) {
    const text = tokens[i]?.text;
    if (text === open) depth += 1;
    else if (text === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findBodyAfterParams(
  tokens: readonly SourceToken[],
  closeParen: number,
): { start: number; end: number } | undefined {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = closeParen + 1; i < tokens.length; i += 1) {
    const text = tokens[i]?.text ?? '';
    if (paren === 0 && bracket === 0 && brace === 0) {
      if (text === ';') return undefined;
      if (text === '{') {
        const end = findMatching(tokens, i, '{', '}');
        return end === -1 ? undefined : { start: i + 1, end };
      }
    }
    if (text === '(') paren += 1;
    else if (text === ')') paren -= 1;
    else if (text === '[') bracket += 1;
    else if (text === ']') bracket -= 1;
    else if (text === '{') brace += 1;
    else if (text === '}') brace -= 1;
  }
  return undefined;
}

function isDeclarationPosition(tokens: readonly SourceToken[], functionIndex: number): boolean {
  let index = functionIndex - 1;
  while (index >= 0 && ['async', 'export', 'default', 'declare'].includes(tokens[index]?.text ?? '')) {
    index -= 1;
  }
  if (index < 0) return true;
  const previous = tokens[index]?.text;
  return previous === ';' || previous === '}' || previous === '{';
}

function normalizeBlockBody(body: readonly string[]): string[] {
  if (body[0] !== 'return') return [...body];
  let depth = 0;
  const topLevelSemicolons: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const text = body[i] ?? '';
    if (text === '(' || text === '[' || text === '{') depth += 1;
    else if (text === ')' || text === ']' || text === '}') depth -= 1;
    else if (text === ';' && depth === 0) topLevelSemicolons.push(i);
  }
  if (topLevelSemicolons.length === 1 && topLevelSemicolons[0] === body.length - 1) {
    return body.slice(1, -1);
  }
  return [...body];
}

function addFunctionDeclaration(tokens: readonly SourceToken[], out: HelperDeclaration[]): void {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token?.kind !== 'identifier' || token.text !== 'function') continue;
    if (!isDeclarationPosition(tokens, i)) continue;
    let cursor = i + 1;
    if (tokens[cursor]?.text === '*') cursor += 1;
    const nameToken = tokens[cursor];
    if (nameToken?.kind !== 'identifier') continue;
    cursor += 1;
    while (cursor < tokens.length && tokens[cursor]?.text !== '(') {
      if (tokens[cursor]?.text === ';' || tokens[cursor]?.text === '{') break;
      cursor += 1;
    }
    if (tokens[cursor]?.text !== '(') continue;
    const closeParen = findMatching(tokens, cursor, '(', ')');
    if (closeParen === -1) continue;
    const body = findBodyAfterParams(tokens, closeParen);
    if (body === undefined) continue;
    const bodyTokens = tokens.slice(body.start, body.end).map((entry) => entry.text);
    const isAsync = tokens[i - 1]?.text === 'async';
    out.push({
      name: nameToken.text,
      line: nameToken.line,
      body: normalizeBlockBody(bodyTokens),
      isAsync,
    });
  }
}

function findArrowIndex(tokens: readonly SourceToken[], start: number): number | undefined {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const text = tokens[i]?.text ?? '';
    if (paren === 0 && bracket === 0 && brace === 0) {
      if (text === '=>') return i;
      if (text === ';') return undefined;
    }
    if (text === '(') paren += 1;
    else if (text === ')') {
      paren -= 1;
      if (paren < 0) return undefined;
    } else if (text === '[') bracket += 1;
    else if (text === ']') bracket -= 1;
    else if (text === '{') brace += 1;
    else if (text === '}') {
      brace -= 1;
      if (brace < 0) return undefined;
    }
  }
  return undefined;
}

function collectArrowExpression(tokens: readonly SourceToken[], arrowIndex: number): string[] {
  const result: string[] = [];
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = arrowIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) break;
    const text = token.text;
    if (paren === 0 && bracket === 0 && brace === 0) {
      if (text === ';') break;
      if (
        result.length > 0 &&
        token.kind === 'identifier' &&
        tokens[i - 1] !== undefined &&
        token.line > tokens[i - 1].line &&
        ['const', 'let', 'var', 'function', 'export', 'class', 'interface', 'type'].includes(text)
      ) {
        break;
      }
    }
    result.push(text);
    if (text === '(') paren += 1;
    else if (text === ')') paren -= 1;
    else if (text === '[') bracket += 1;
    else if (text === ']') bracket -= 1;
    else if (text === '{') brace += 1;
    else if (text === '}') brace -= 1;
    if (paren < 0 || bracket < 0 || brace < 0) break;
  }
  return result;
}

function addVariableHelpers(tokens: readonly SourceToken[], out: HelperDeclaration[]): void {
  for (let i = 0; i < tokens.length; i += 1) {
    const keyword = tokens[i];
    if (keyword?.kind !== 'identifier' || !['const', 'let', 'var'].includes(keyword.text)) {
      continue;
    }
    const nameToken = tokens[i + 1];
    if (nameToken?.kind !== 'identifier') continue;
    // A for/for-await binding is not an assignment helper declaration.
    const open = tokens[i - 1]?.text === '(';
    const owner = tokens[i - 2]?.text;
    if (open && (owner === 'for' || (owner === 'await' && tokens[i - 3]?.text === 'for'))) {
      continue;
    }
    let cursor = i + 2;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    while (cursor < tokens.length && tokens[cursor]?.text !== '=') {
      const text = tokens[cursor]?.text ?? '';
      if (paren === 0 && bracket === 0 && brace === 0 && (text === ';' || text === ',')) break;
      if (text === '(') paren += 1;
      else if (text === ')') paren -= 1;
      else if (text === '[') bracket += 1;
      else if (text === ']') bracket -= 1;
      else if (text === '{') brace += 1;
      else if (text === '}') brace -= 1;
      cursor += 1;
    }
    if (tokens[cursor]?.text !== '=') continue;
    let initializer = cursor + 1;
    let isAsync = false;
    if (tokens[initializer]?.text === 'async') {
      isAsync = true;
      initializer += 1;
    }
    const first = tokens[initializer];
    if (first === undefined) continue;

    if (first.text === 'function') {
      let functionCursor = initializer + 1;
      if (tokens[functionCursor]?.text === '*') functionCursor += 1;
      if (tokens[functionCursor]?.kind === 'identifier') functionCursor += 1;
      while (functionCursor < tokens.length && tokens[functionCursor]?.text !== '(') {
        if (tokens[functionCursor]?.text === ';') break;
        functionCursor += 1;
      }
      if (tokens[functionCursor]?.text !== '(') continue;
      const closeParen = findMatching(tokens, functionCursor, '(', ')');
      if (closeParen === -1) continue;
      const body = findBodyAfterParams(tokens, closeParen);
      if (body === undefined) continue;
      out.push({
        name: nameToken.text,
        line: nameToken.line,
        body: normalizeBlockBody(tokens.slice(body.start, body.end).map((entry) => entry.text)),
        isAsync,
      });
      continue;
    }

    const isArrowCandidate = first.kind === 'identifier' || first.text === '(' || first.text === '<';
    if (!isArrowCandidate) continue;
    const arrowIndex = findArrowIndex(tokens, initializer);
    if (arrowIndex === undefined) continue;
    const afterArrow = tokens[arrowIndex + 1];
    if (afterArrow === undefined) continue;
    let body: string[];
    if (afterArrow.text === '{') {
      const end = findMatching(tokens, arrowIndex + 1, '{', '}');
      if (end === -1) continue;
      body = normalizeBlockBody(tokens.slice(arrowIndex + 2, end).map((entry) => entry.text));
    } else {
      body = collectArrowExpression(tokens, arrowIndex);
    }
    if (body.length === 0) continue;
    out.push({ name: nameToken.text, line: nameToken.line, body, isAsync });
  }
}

function collectHelpers(tokens: readonly SourceToken[]): HelperDeclaration[] {
  const helpers: HelperDeclaration[] = [];
  addFunctionDeclaration(tokens, helpers);
  addVariableHelpers(tokens, helpers);
  // Drop exact duplicate parses (e.g. a function expression seen by both passes)
  // and sort deterministically.
  const seen = new Set<string>();
  const unique: HelperDeclaration[] = [];
  for (const helper of helpers) {
    const key = `${helper.name}@${helper.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(helper);
  }
  return unique;
}

function buildNormalizedLines(tokens: readonly SourceToken[]): NormalizedLine[] {
  const byLine = new Map<number, string[]>();
  for (const token of tokens) {
    const lineTokens = byLine.get(token.line);
    if (lineTokens === undefined) byLine.set(token.line, [token.text]);
    else lineTokens.push(token.text);
  }
  const lines: NormalizedLine[] = [];
  for (const line of [...byLine.keys()].sort((a, b) => a - b)) {
    const parts = byLine.get(line) ?? [];
    if (parts.length === 0) continue;
    const text = parts.join(' ');
    lines.push({
      text,
      line,
      tokenCount: parts.length,
      hash: fnv1a32(text),
    });
  }
  return lines;
}

function normalizeBlockText(texts: readonly string[]): string {
  return texts.join('\n');
}

function analyzeHelperClusters(
  files: Readonly<Record<string, string>>,
  tokenCache: ReadonlyMap<string, readonly SourceToken[]>,
): DuplicateCluster[] {
  const namedGroups = new Map<string, DuplicateOccurrence[]>();
  const bodyGroups = new Map<string, { label: string; occurrences: DuplicateOccurrence[] }>();

  for (const file of [...Object.keys(files)].sort()) {
    const tokens = tokenCache.get(file) ?? [];
    for (const helper of collectHelpers(tokens)) {
      if (TRACKED_HELPER_NAMES.has(helper.name)) {
        const list = namedGroups.get(helper.name) ?? [];
        list.push({ file, line: helper.line, name: helper.name });
        namedGroups.set(helper.name, list);
      }
      if (helper.body.length < HELPER_MIN_TOKENS) continue;
      const signature = `${helper.isAsync ? 'async' : 'sync'}\u0001${helper.body.join('\u0001')}`;
      const key = hashText(signature);
      const group = bodyGroups.get(key) ?? {
        label: `${helper.name} helper body (${helper.body.length} tokens)`,
        occurrences: [],
      };
      group.occurrences.push({ file, line: helper.line, name: helper.name });
      bodyGroups.set(key, group);
    }
  }

  const clusters: DuplicateCluster[] = [];
  for (const [name, occurrences] of namedGroups) {
    if (occurrences.length < 2) continue;
    clusters.push({
      kind: 'named-helper',
      key: name,
      label: `helper \`${name}\` repeated`,
      occurrences: occurrences.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    });
  }
  for (const [key, group] of bodyGroups) {
    const distinctLocations = new Set(group.occurrences.map((occ) => `${occ.file}:${occ.line}`));
    if (distinctLocations.size < 2) continue;
    const names = [...new Set(group.occurrences.map((occ) => occ.name ?? 'helper'))].sort();
    clusters.push({
      kind: 'helper-body',
      key,
      label: `${names.join('/')} repeated helper body`,
      occurrences: group.occurrences.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    });
  }
  return clusters;
}

function analyzeBlockClusters(
  files: Readonly<Record<string, string>>,
  tokenCache: ReadonlyMap<string, readonly SourceToken[]>,
): DuplicateCluster[] {
  const fileNames = [...Object.keys(files)].sort();
  const normalizedLines = fileNames.map((file) => buildNormalizedLines(tokenCache.get(file) ?? []));

  let pow1 = 1;
  let pow2 = 1;
  for (let i = 0; i < BLOCK_LINES; i += 1) {
    pow1 = Math.imul(pow1, B1) >>> 0;
    pow2 = Math.imul(pow2, B2) >>> 0;
  }

  const buckets = new Map<string, TokenWindowOccurrence[]>();
  for (let fileIndex = 0; fileIndex < normalizedLines.length; fileIndex += 1) {
    const lines = normalizedLines[fileIndex] ?? [];
    if (lines.length < BLOCK_LINES) continue;
    let h1 = 0;
    let h2 = 0;
    let tokenSum = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const entry = lines[i];
      if (entry === undefined) continue;
      h1 = (Math.imul(h1, B1) + entry.hash) >>> 0;
      h2 = (Math.imul(h2, B2) + entry.hash) >>> 0;
      tokenSum += entry.tokenCount;
      if (i >= BLOCK_LINES) {
        const removed = lines[i - BLOCK_LINES];
        if (removed !== undefined) {
          h1 = (h1 - Math.imul(removed.hash, pow1)) >>> 0;
          h2 = (h2 - Math.imul(removed.hash, pow2)) >>> 0;
          tokenSum -= removed.tokenCount;
        }
      }
      if (i < BLOCK_LINES - 1) continue;
      if (tokenSum < BLOCK_MIN_TOKENS) continue;
      const key = `${h1}:${h2}`;
      const bucket = buckets.get(key);
      const occurrence: TokenWindowOccurrence = { fileIndex, start: i - BLOCK_LINES + 1 };
      if (bucket === undefined) buckets.set(key, [occurrence]);
      else bucket.push(occurrence);
    }
  }

  const covered = new Map<string, UnitInterval[]>();
  const clusterMap = new Map<
    string,
    {
      label: string;
      lineCount: number;
      tokenCount: number;
      occurrences: Map<string, DuplicateOccurrence>;
    }
  >();

  for (const occurrences of buckets.values()) {
    if (occurrences.length < 2) continue;
    for (let a = 0; a < occurrences.length; a += 1) {
      for (let b = a + 1; b < occurrences.length; b += 1) {
        let first = occurrences[a];
        let second = occurrences[b];
        if (first === undefined || second === undefined) continue;
        if (first.fileIndex === second.fileIndex && Math.abs(first.start - second.start) < BLOCK_LINES) {
          continue;
        }
        if (
          first.fileIndex > second.fileIndex ||
          (first.fileIndex === second.fileIndex && first.start > second.start)
        ) {
          const swap = first;
          first = second;
          second = swap;
        }
        const linesA = normalizedLines[first.fileIndex] ?? [];
        const linesB = normalizedLines[second.fileIndex] ?? [];
        let windowMatches = true;
        for (let k = 0; k < BLOCK_LINES; k += 1) {
          if (linesA[first.start + k]?.text !== linesB[second.start + k]?.text) {
            windowMatches = false;
            break;
          }
        }
        if (!windowMatches) continue;

        const delta = first.start - second.start;
        const pairKey = `${first.fileIndex}|${second.fileIndex}|${delta}`;
        const intervals = covered.get(pairKey) ?? [];
        const isCovered = intervals.some(
          (interval) =>
            first !== undefined &&
            first.start >= interval.aStart &&
            first.start + BLOCK_LINES <= interval.aEnd,
        );
        if (isCovered) continue;

        let left = 0;
        while (
          first.start - left > 0 &&
          second.start - left > 0 &&
          linesA[first.start - left - 1]?.text === linesB[second.start - left - 1]?.text
        ) {
          left += 1;
        }
        let right = BLOCK_LINES;
        while (
          first.start + right < linesA.length &&
          second.start + right < linesB.length &&
          linesA[first.start + right]?.text === linesB[second.start + right]?.text
        ) {
          right += 1;
        }
        const startA = first.start - left;
        const startB = second.start - left;
        const lineCount = left + right;
        intervals.push({
          aStart: startA,
          aEnd: startA + lineCount,
          bStart: startB,
          bEnd: startB + lineCount,
        });
        covered.set(pairKey, intervals);

        let tokenCount = 0;
        const textSlice: string[] = [];
        for (let k = 0; k < lineCount; k += 1) {
          const entry = linesA[startA + k];
          if (entry === undefined) continue;
          tokenCount += entry.tokenCount;
          textSlice.push(entry.text);
        }
        if (tokenCount < BLOCK_MIN_TOKENS) continue;
        const signature = normalizeBlockText(textSlice);
        const key = hashText(signature);
        const cluster = clusterMap.get(key) ?? {
          label: `duplicated block (${lineCount} lines, ${tokenCount} tokens)`,
          lineCount,
          tokenCount,
          occurrences: new Map<string, DuplicateOccurrence>(),
        };
        for (const [fileIndex, start] of [
          [first.fileIndex, startA],
          [second.fileIndex, startB],
        ] as const) {
          const file = fileNames[fileIndex];
          const startLine = normalizedLines[fileIndex]?.[start];
          const endLine = normalizedLines[fileIndex]?.[start + lineCount - 1];
          if (file === undefined || startLine === undefined) continue;
          const occKey = `${file}|${startLine.line}`;
          if (!cluster.occurrences.has(occKey)) {
            cluster.occurrences.set(occKey, {
              file,
              line: startLine.line,
              ...(endLine === undefined ? {} : { endLine: endLine.line }),
            });
          }
        }
        clusterMap.set(key, cluster);
      }
    }
  }

  const clusters: DuplicateCluster[] = [];
  for (const [key, cluster] of clusterMap) {
    const occurrences = [...cluster.occurrences.values()];
    if (occurrences.length < 2) continue;
    clusters.push({
      kind: 'block',
      key,
      label: cluster.label,
      lineCount: cluster.lineCount,
      tokenCount: cluster.tokenCount,
      occurrences: occurrences.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    });
  }
  return clusters;
}

export function analyzeDuplicateFiles(files: Readonly<Record<string, string>>): DuplicateCluster[] {
  const tokenCache = new Map<string, readonly SourceToken[]>();
  for (const file of Object.keys(files)) {
    tokenCache.set(file, tokenize(files[file] ?? ''));
  }
  const clusters = [...analyzeHelperClusters(files, tokenCache), ...analyzeBlockClusters(files, tokenCache)];
  return clusters.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key) || a.label.localeCompare(b.label),
  );
}

export function clusterBaselineKey(cluster: Pick<DuplicateCluster, 'kind' | 'key'>): string {
  return `${cluster.kind}:${cluster.key}`;
}

export function clusterFileCounts(cluster: DuplicateCluster): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const occurrence of cluster.occurrences) {
    counts[occurrence.file] = (counts[occurrence.file] ?? 0) + 1;
  }
  return counts;
}
