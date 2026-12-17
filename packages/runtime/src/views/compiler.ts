/**
 * View compiler facade: compiles cached IR from normalized messages, lowers to
 * the requested view, and exposes stable pointers/line slices.
 */
import type {
  Message,
  PointerResolution,
  RecallSource,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  ViewPointer,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { buildTranscriptIr, type CompiledTranscript, emitNodes } from './ir.ts';
import {
  capLinesToTokens,
  lowerAdaptive,
  lowerBrief,
  patternFor,
  pointerRef,
  renderTransposed,
} from './lower.ts';
import { dedupePointers, pointerForNode, resolvePointerLines } from './pointers.ts';
import { countTokens, hashText } from './tokenizer.ts';

const MAX_CACHE = 32;
const cache = new Map<string, CompiledTranscript>();

function edgeFingerprint(message: Message | undefined): string {
  if (message === undefined) return '';
  const summary = message.blocks
    .map((block) => (block.type === 'text' ? block.text.slice(0, 64) : block.type))
    .join(',');
  return `${message.id}:${message.blocks.length}:${summary}`;
}

function cacheKey(input: {
  sessionId: string;
  projectionHeadSeq: number;
  source: RecallSource;
  redact: boolean;
  messages: readonly Message[];
}): string {
  const last = input.messages[input.messages.length - 1];
  const first = input.messages[0];
  const edgeHash = hashText(`${edgeFingerprint(first)}|${edgeFingerprint(last)}`);
  return [
    input.sessionId,
    input.projectionHeadSeq,
    input.source,
    input.redact ? 'r' : 'p',
    input.messages.length,
    first?.seq ?? 0,
    last?.seq ?? 0,
    edgeHash,
  ].join('|');
}

export function compileTranscript(input: {
  sessionId: string;
  messages: readonly Message[];
  projectionHeadSeq: number;
  source: RecallSource;
  redact?: boolean;
}): CompiledTranscript {
  const redact = input.redact ?? true;
  const key = cacheKey({ ...input, redact });
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const compiled = buildTranscriptIr({ ...input, redact });
  cache.set(key, compiled);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return compiled;
}

export function invalidateCompiledViews(sessionId?: string): void {
  if (sessionId === undefined) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(`${sessionId}|`)) cache.delete(key);
  }
}

function viewPointers(
  compiled: CompiledTranscript,
  key: 'content' | 'contentBrief' | 'contentView',
): ViewPointer[] {
  const pointers: ViewPointer[] = [];
  for (const node of compiled.nodes) {
    if (node.type === 'meta' || node.type === 'meta_header') continue;
    const content =
      key === 'content' ? node.content : key === 'contentBrief' ? node.contentBrief : node.contentView;
    if (content === undefined || content === null || content.length === 0) continue;
    const pointer = pointerForNode(compiled, node);
    if (pointer !== undefined) pointers.push(pointer);
  }
  return dedupePointers(pointers);
}

export function buildSessionView(compiled: CompiledTranscript, opts: SessionViewOptions = {}): SessionView {
  const requested = opts.view;
  const kind: SessionViewKind =
    requested ?? (opts.grep !== undefined || opts.query !== undefined ? 'adaptive' : 'brief');
  const totalLines = compiled.lines.length;
  let lines: string[];
  let pointers: ViewPointer[];

  if (kind === 'full') {
    lines = [...compiled.lines];
    pointers = viewPointers(compiled, 'content');
  } else if (kind === 'brief') {
    lowerBrief(compiled, {
      ...(opts.truncateAssistant !== undefined ? { truncateAssistant: opts.truncateAssistant } : {}),
      ...(opts.truncateUser !== undefined ? { truncateUser: opts.truncateUser } : {}),
    });
    lines = emitNodes(compiled.nodes, 'contentBrief');
    pointers = viewPointers(compiled, 'contentBrief');
  } else if (kind === 'adaptive') {
    const pattern = patternFor({
      ...(opts.grep !== undefined ? { grep: opts.grep } : {}),
      ...(opts.query !== undefined ? { query: opts.query } : {}),
    });
    if (pattern === undefined) {
      lowerBrief(compiled, {});
      lines = emitNodes(compiled.nodes, 'contentBrief');
      pointers = viewPointers(compiled, 'contentBrief');
    } else {
      lowerAdaptive(compiled, pattern);
      lines = emitNodes(compiled.nodes, 'contentView');
      pointers = viewPointers(compiled, 'contentView');
    }
  } else {
    const pattern = patternFor({
      ...(opts.grep !== undefined ? { grep: opts.grep } : {}),
      ...(opts.query !== undefined ? { query: opts.query } : {}),
    });
    if (pattern === undefined) {
      throw new DirijenError('INVALID_STATE', 'transposed view requires grep or query');
    }
    lines = renderTransposed(compiled, pattern);
    const matched: ViewPointer[] = [];
    for (const node of compiled.nodes) {
      if (!node.searchable) continue;
      if (!node.content.some((line) => pattern.test(line))) continue;
      const pointer = pointerForNode(compiled, node);
      if (pointer !== undefined) matched.push(pointer);
    }
    pointers = dedupePointers(matched);
  }

  let truncated = false;
  if (opts.lines !== undefined) {
    const start = Math.max(1, Math.floor(opts.lines.start));
    const end = Math.max(start, Math.floor(opts.lines.end));
    const sliced = lines.slice(start - 1, end);
    if (sliced.length !== lines.length) truncated = true;
    lines = sliced;
  }

  if (opts.maxTokens !== undefined) {
    const capped = capLinesToTokens(
      lines,
      opts.maxTokens,
      compiled.sessionId,
      kind === 'full' ? totalLines : totalLines,
      kind === 'full' ? undefined : 1,
    );
    lines = capped.lines;
    truncated = truncated || capped.truncated;
  }

  const markdown = lines.join('\n');
  return {
    sessionId: compiled.sessionId,
    view: kind,
    source: compiled.source,
    projectionHeadSeq: compiled.projectionHeadSeq,
    markdown,
    lines,
    pointers,
    totalLines,
    tokens: countTokens(markdown),
    truncated,
    ...(compiled.compactSummary ? { compactSummary: true } : {}),
    redactionCount: compiled.redactionCount,
  };
}

export function resolveCompiledPointer(
  compiled: CompiledTranscript,
  pointer: {
    sessionId?: string;
    startLine: number;
    endLine: number;
    projectionHeadSeq?: number;
  },
  opts: { maxTokens?: number; contextLines?: number } = {},
): PointerResolution {
  return resolvePointerLines(compiled, pointer, opts);
}

export { pointerRef };
