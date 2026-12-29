/**
 * View lowerings over the compiled IR. Every lowering only selects, hides,
 * truncates or annotates existing nodes; full-view line numbers never change.
 */
import { DirijenError, errorMessage, type SessionViewChunk } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import { patternQueryTerms } from '../text.ts';
import { type CompiledTranscript, emitNodes, type IrNode, SEP, type SectionRole, walkNodes } from './ir.ts';
import { countTokens, truncateTokens } from './tokenizer.ts';

export const DEFAULT_TRUNCATE_ASSISTANT = RUNTIME_DEFAULTS.views.truncateAssistant;
export const DEFAULT_TRUNCATE_USER = RUNTIME_DEFAULTS.views.truncateUser;
/** Deterministic number of rendered lines per paging chunk. */
export const VIEW_CHUNK_LINES = 200;
const MAX_PATTERN_LENGTH = RUNTIME_DEFAULTS.views.maxPatternLength;

/** Format a bare inclusive line span (`L12-L14`, collapsing single lines to `L12`). */
export function lineSpan(startLine: number, endLine: number): string {
  return endLine <= startLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
}

export function pointerRef(sessionId: string, startLine: number, endLine: number): string {
  return `${sessionId}:${lineSpan(startLine, endLine)}`;
}

export function bracketPointer(sessionId: string, startLine: number, endLine: number): string {
  return `[${pointerRef(sessionId, startLine, endLine)}]`;
}

export function parenPointer(sessionId: string, startLine: number, endLine: number): string {
  return `(${pointerRef(sessionId, startLine, endLine)})`;
}

/**
 * VCC-style call + result pointer pair (session prefix once), e.g.
 * `(ses:L12-L14,L17-L20)`, keeping stable `Lstart-Lend` coordinates.
 */
export function pointerPair(
  sessionId: string,
  call: { start: number; end: number },
  result?: { start: number; end: number },
): string {
  const callRef = pointerRef(sessionId, call.start, call.end);
  if (result === undefined) return `(${callRef})`;
  return `(${callRef},${lineSpan(result.start, result.end)})`;
}

function resolveChunkLines(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return VIEW_CHUNK_LINES;
  return Math.max(1, Math.floor(value));
}

/** Deterministic cursor for one numbered view chunk. */
export function viewChunkCursor(index: number): string {
  return `chunk:${index}`;
}

/** Parse a view chunk cursor; returns undefined when the cursor is malformed. */
export function parseViewChunkCursor(cursor: string): number | undefined {
  const match = /^chunk:([1-9]\d*)$/.exec(cursor);
  if (!match) return undefined;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) ? index : undefined;
}

/**
 * Build a deterministic chunk manifest over rendered view lines: contiguous
 * numbered chunks with stable line ranges, line/word counts, and cursors.
 */
export function buildViewChunks(
  lines: readonly string[],
  opts: { chunkLines?: number } = {},
): SessionViewChunk[] {
  const size = resolveChunkLines(opts.chunkLines);
  const chunks: SessionViewChunk[] = [];
  for (let start = 1, index = 1; start <= lines.length; start += size, index += 1) {
    const end = Math.min(lines.length, start + size - 1);
    const slice = lines.slice(start - 1, end);
    chunks.push({
      index,
      startLine: start,
      endLine: end,
      lineCount: slice.length,
      wordCount: countTokens(slice.join('\n')),
      cursor: viewChunkCursor(index),
    });
  }
  return chunks;
}

export function nodeRange(node: {
  startLine?: number | undefined;
  endLine?: number | undefined;
}): { start: number; end: number } | undefined {
  if (node.startLine === undefined || node.endLine === undefined) return undefined;
  return { start: node.startLine + 1, end: node.endLine + 1 };
}

function blockRange(nodes: readonly IrNode[], blk: number): { start: number; end: number } | undefined {
  let start = Number.POSITIVE_INFINITY;
  let end = -1;
  for (const node of nodes) {
    if (node.blk !== blk) continue;
    const range = nodeRange(node);
    if (range === undefined) continue;
    if (range.start < start) start = range.start;
    if (range.end > end) end = range.end;
  }
  return end >= 0 ? { start, end } : undefined;
}

function sectionRange(nodes: readonly IrNode[], sec: number): { start: number; end: number } | undefined {
  let start = Number.POSITIVE_INFINITY;
  let end = -1;
  for (const node of nodes) {
    if (node.sec !== sec) continue;
    const range = nodeRange(node);
    if (range === undefined) continue;
    if (range.start < start) start = range.start;
    if (range.end > end) end = range.end;
  }
  return end >= 0 ? { start, end } : undefined;
}

/** Guard a user-supplied regex before compiling (bounded length, no nested quantifiers). */
export function compileSafePattern(
  pattern: string,
  flags = '',
  maxPatternLength: number = MAX_PATTERN_LENGTH,
): RegExp {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new DirijenError('INVALID_STATE', 'search pattern is empty');
  }
  if (pattern.length > maxPatternLength) {
    throw new DirijenError('INVALID_STATE', `search pattern exceeds ${maxPatternLength} characters`);
  }
  if (pattern.includes('\0')) throw new DirijenError('INVALID_STATE', 'search pattern contains a NUL byte');
  // Reject the common nested-quantifier backtracking shapes before execution.
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) {
    throw new DirijenError('INVALID_STATE', 'search pattern has unsafe nested quantifiers');
  }
  try {
    const cleanFlags = flags.replace(/[gy]/g, '');
    try {
      return new RegExp(pattern, cleanFlags);
    } catch {
      // Malformed user syntax is an ordinary literal search, not a failed recall.
      return new RegExp(escapeRegex(pattern), cleanFlags);
    }
  } catch (error) {
    throw new DirijenError('INVALID_STATE', `invalid search pattern: ${errorMessage(error)}`);
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build the effective matcher from either `grep` (regex) or `query` (keyword terms). */
export function patternFor(
  opts: { grep?: string; query?: string },
  maxPatternLength: number = MAX_PATTERN_LENGTH,
): RegExp | undefined {
  if (opts.grep !== undefined && opts.grep !== '') return compileSafePattern(opts.grep, '', maxPatternLength);
  const query = opts.query?.trim();
  if (!query) return undefined;
  const chosen = patternQueryTerms(query);
  if (chosen.length === 0) return undefined;
  return compileSafePattern(chosen.map(escapeRegex).join('|'), 'i', maxPatternLength);
}

function sectionRoles(nodes: readonly IrNode[]): Map<number, SectionRole> {
  const roles = new Map<number, SectionRole>();
  for (const node of nodes) {
    if (node.type === 'meta_header' && node.sec !== undefined && node.role !== undefined) {
      roles.set(node.sec, node.role);
    }
  }
  return roles;
}

function toolResultRanges(nodes: readonly IrNode[]): Map<string, { start: number; end: number }> {
  const byId = new Map<string, { start: number; end: number }>();
  for (const node of nodes) {
    if (node.type !== 'tool_result' && node.type !== 'tool_error') continue;
    if (node.toolId === undefined || node.sec === undefined) continue;
    const range = sectionRange(nodes, node.sec);
    if (range !== undefined) byId.set(node.toolId, range);
  }
  return byId;
}

function isThinkingNode(node: IrNode): boolean {
  return node.type === 'thinking' || node.type === 'redacted_thinking';
}

function isTruncatable(node: IrNode): boolean {
  if (node.type === 'meta' || node.type === 'meta_header' || isThinkingNode(node)) return false;
  if (node.type.endsWith('_image') || node.type.endsWith('_document')) return false;
  return true;
}

/** Attach brief-view content to every node; returns full lines for fallback. */
export function lowerBrief(
  compiled: CompiledTranscript,
  opts: { truncateAssistant?: number; truncateUser?: number } = {},
): void {
  const truncateAssistant = opts.truncateAssistant ?? DEFAULT_TRUNCATE_ASSISTANT;
  const truncateUser = opts.truncateUser ?? DEFAULT_TRUNCATE_USER;
  const nodes = compiled.nodes;
  const roles = sectionRoles(nodes);
  const resultRanges = toolResultRanges(nodes);

  const visible = new Set<number>();
  const hasNonThink = new Set<number>();
  for (const node of nodes) {
    if (node.sec === undefined) continue;
    if (node.type === 'meta' && node.content[0]?.startsWith('>>>tool_call') && node.briefHidden !== true) {
      hasNonThink.add(node.sec);
      continue;
    }
    if (
      node.type !== 'meta' &&
      node.type !== 'meta_header' &&
      node.type !== 'tool_call' &&
      !isThinkingNode(node)
    ) {
      hasNonThink.add(node.sec);
    }
  }
  for (const [sec, role] of roles) {
    if (role === 'tool' || role === 'tool_error' || role === 'system') continue;
    if (!hasNonThink.has(sec)) continue;
    visible.add(sec);
  }

  const merge = new Set<number>();
  const allSecs = [...roles.keys()].sort((a, b) => a - b);
  for (let i = 1; i < allSecs.length; i += 1) {
    const current = allSecs[i];
    if (current === undefined || !visible.has(current) || roles.get(current) !== 'assistant') continue;
    for (let j = i - 1; j >= 0; j -= 1) {
      const previous = allSecs[j];
      if (previous === undefined || !visible.has(previous)) continue;
      if (roles.get(previous) === 'assistant') merge.add(current);
      break;
    }
  }

  nodes.forEach((node, index) => {
    const sec = node.sec;
    if (sec === undefined && node.type === 'meta' && node.content.includes(SEP)) {
      let nextSec: number | undefined;
      for (let j = index + 1; j < nodes.length; j += 1) {
        if (nodes[j]?.sec !== undefined) {
          nextSec = nodes[j]?.sec;
          break;
        }
      }
      if (nextSec === undefined || !visible.has(nextSec) || merge.has(nextSec)) {
        node.contentBrief = null;
      } else {
        const hasEarlierVisible = [...visible].some((candidate) => candidate < nextSec);
        node.contentBrief = hasEarlierVisible ? [''] : null;
      }
      return;
    }
    if (sec !== undefined && !visible.has(sec)) {
      node.contentBrief = null;
      return;
    }
    if (sec !== undefined && merge.has(sec) && node.type === 'meta_header') {
      node.contentBrief = null;
      return;
    }
    if (isThinkingNode(node)) {
      node.contentBrief = null;
      return;
    }
    if (node.type === 'meta') {
      const first = node.content[0] ?? '';
      if (
        first.startsWith('>>>thinking') ||
        first.startsWith('<<<thinking') ||
        first.startsWith('>>>redacted_thinking') ||
        first.startsWith('<<<redacted_thinking')
      ) {
        node.contentBrief = null;
        return;
      }
      if (first.startsWith('>>>tool_call')) {
        if (node.briefHidden === true) {
          node.contentBrief = null;
          return;
        }
        const summary = node.toolSummary ?? '* unknown';
        const range = node.blk !== undefined ? blockRange(nodes, node.blk) : undefined;
        let line = summary;
        if (range !== undefined) {
          const resultRange = node.toolId !== undefined ? resultRanges.get(node.toolId) : undefined;
          line = `${summary} ${pointerPair(compiled.sessionId, range, resultRange)}`;
        }
        node.contentBrief = [line];
        return;
      }
      if (first === '<<<tool_call') {
        node.contentBrief = null;
        return;
      }
      node.contentBrief = [...node.content];
      return;
    }
    if (node.type === 'tool_call') {
      node.contentBrief = null;
      return;
    }
    if (node.type === 'meta_header') {
      node.contentBrief = [...node.content];
      return;
    }
    if (isTruncatable(node)) {
      const range = nodeRange(node);
      const ref = range !== undefined ? pointerRef(compiled.sessionId, range.start, range.end) : '';
      const text = node.content.join('\n');
      const limit = node.type === 'user' ? truncateUser : truncateAssistant;
      const out = limit > 0 ? truncateTokens(text, limit, ref) : text;
      const lines = out.split('\n');
      while (lines[0] === '') lines.shift();
      node.contentBrief = lines;
      return;
    }
    node.contentBrief = [...node.content];
  });
}

export interface IrMatch {
  node: IrNode;
  lines: Array<{ line: number; text: string }>;
}

export function findMatches(compiled: CompiledTranscript, regex: RegExp): IrMatch[] {
  const matches: IrMatch[] = [];
  for (const node of compiled.nodes) {
    if (!node.searchable) continue;
    const range = nodeRange(node);
    if (range === undefined) continue;
    const lines: Array<{ line: number; text: string }> = [];
    node.content.forEach((text, index) => {
      if (regex.test(text)) lines.push({ line: range.start + index, text });
    });
    if (lines.length > 0) matches.push({ node, lines });
  }
  return matches;
}

/** Adaptive view: preserve conversation structure and show only matching blocks. */
export function lowerAdaptive(compiled: CompiledTranscript, regex: RegExp): void {
  const nodes = compiled.nodes;
  const matches = findMatches(compiled, regex);
  const matchedNodes = new Set(matches.map((match) => match.node));
  const matchedLines = new Map(matches.map((match) => [match.node, match.lines]));

  const blockVisible = new Map<number, boolean>();
  for (const match of matches) {
    if (match.node.blk !== undefined) blockVisible.set(match.node.blk, true);
  }

  const visibleSecs = new Set<number>();
  for (const match of matches) {
    if (match.node.sec !== undefined) visibleSecs.add(match.node.sec);
  }
  const sectionHasBlock = new Set<number>();
  for (const node of nodes) {
    if (node.sec !== undefined && node.blk !== undefined && blockVisible.get(node.blk) === true) {
      sectionHasBlock.add(node.sec);
    }
  }

  const headerFor = (node: IrNode): string[] => {
    const header = node.content[0] ?? '';
    return [header, ''];
  };

  nodes.forEach((node, index) => {
    const sec = node.sec;
    if (sec === undefined && node.type === 'meta' && node.content.includes(SEP)) {
      let nextVisible = false;
      for (let j = index + 1; j < nodes.length; j += 1) {
        const next = nodes[j];
        if (next?.sec !== undefined) {
          nextVisible = visibleSecs.has(next.sec) && sectionHasBlock.has(next.sec);
          break;
        }
      }
      let prevVisible = false;
      const seenPrev = new Set<number>();
      for (let j = index - 1; j >= 0; j -= 1) {
        const prev = nodes[j];
        if (prev?.sec === undefined || seenPrev.has(prev.sec)) continue;
        seenPrev.add(prev.sec);
        if (visibleSecs.has(prev.sec) && sectionHasBlock.has(prev.sec)) {
          prevVisible = true;
          break;
        }
      }
      node.contentView = nextVisible && prevVisible ? [...node.content] : null;
      return;
    }
    if (node.type === 'meta_header') {
      node.contentView = sec !== undefined && sectionHasBlock.has(sec) ? headerFor(node) : null;
      return;
    }
    if (node.type === 'meta') {
      const first = node.content[0] ?? '';
      const isBlockMeta =
        first.startsWith('>>>thinking') ||
        first.startsWith('<<<thinking') ||
        first.startsWith('>>>redacted_thinking') ||
        first.startsWith('<<<redacted_thinking') ||
        first.startsWith('>>>tool_call ') ||
        first.startsWith('>>>diff ') ||
        first === '<<<tool_call' ||
        first === '<<<diff';
      if (isBlockMeta) {
        if (node.blk === undefined || blockVisible.get(node.blk) !== true) {
          node.contentView = null;
          return;
        }
        node.contentView = [...node.content];
        return;
      }
      node.contentView = sec !== undefined && sectionHasBlock.has(sec) ? [...node.content] : null;
      return;
    }
    if (node.searchable) {
      if (!matchedNodes.has(node)) {
        node.contentView = null;
        return;
      }
      const range = nodeRange(node);
      const lines = matchedLines.get(node) ?? [];
      const head = range ? [parenPointer(compiled.sessionId, range.start, range.end)] : [];
      node.contentView = [...head, ...lines.map((item) => `  ${item.line}: ${item.text}`)];
      return;
    }
    node.contentView = null;
  });
}

/** Transposed view: flat list of matching blocks with the same match set. */
export function renderTransposed(compiled: CompiledTranscript, regex: RegExp): string[] {
  const matches = findMatches(compiled, regex);
  const lines: string[] = [];
  for (const match of matches) {
    const range = nodeRange(match.node);
    const ref =
      range !== undefined
        ? parenPointer(compiled.sessionId, range.start, range.end)
        : `(${compiled.sessionId})`;
    const role = match.node.role;
    const tag =
      role !== undefined && role !== match.node.type ? `${role}/${match.node.type}` : match.node.type;
    if (lines.length > 0) lines.push('');
    lines.push(`${ref} [${tag}]`);
    for (const item of match.lines) lines.push(`  ${item.line}: ${item.text}`);
  }
  return lines;
}

/** Truncate a rendered view to a token budget, appending a pointer to the rest. */
export function capLinesToTokens(
  lines: string[],
  maxTokens: number | undefined,
  sessionId: string,
  fullTotalLines: number,
  pointerStart?: number,
): { lines: string[]; truncated: boolean; tokens: number } {
  const fullTokens = countTokens(lines.join('\n'));
  if (maxTokens === undefined || maxTokens <= 0 || fullTokens <= maxTokens) {
    return { lines: [...lines], truncated: false, tokens: fullTokens };
  }
  const sampleNext = Math.min(fullTotalLines, pointerStart ?? 1);
  const sampleFooter = `...(truncated from ${pointerRef(sessionId, sampleNext, fullTotalLines)})`;
  const reserve = countTokens(sampleFooter);
  const kept: string[] = [];
  let used = 0;
  let index = 0;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const lineTokens = countTokens(line);
    if (used + lineTokens + reserve > maxTokens && kept.length > 0) break;
    if (used + lineTokens + reserve > maxTokens && kept.length === 0 && lineTokens >= maxTokens) break;
    kept.push(line);
    used += lineTokens;
  }
  const nextLine = Math.min(fullTotalLines, (pointerStart ?? 1) + (pointerStart === 1 ? 0 : kept.length));
  const ref = pointerRef(sessionId, nextLine, fullTotalLines);
  const footer = `...(truncated from ${ref})`;
  kept.push(footer);
  const text = kept.join('\n');
  return { lines: kept, truncated: true, tokens: countTokens(text) };
}

export { emitNodes, walkNodes };
