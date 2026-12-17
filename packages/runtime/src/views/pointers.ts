/**
 * Stable full-view pointer construction and resolution. Coordinates are
 * 1-based inclusive line numbers; a pointer without a matching projection head
 * is marked stale rather than silently pointing at different content.
 */
import type { PointerResolution, RecallSource, ViewPointer } from '@dirijen/protocol';
import type { CompiledTranscript } from './ir.ts';
import { nodeRange } from './lower.ts';
import { countTokens, truncateTokens } from './tokenizer.ts';

export function pointerForNode(
  compiled: CompiledTranscript,
  node: { startLine?: number; endLine?: number; seq?: number; blockId?: string },
): ViewPointer | undefined {
  const range = nodeRange(node);
  if (range === undefined) return undefined;
  const pointer: ViewPointer = {
    sessionId: compiled.sessionId,
    view: 'full',
    startLine: range.start,
    endLine: range.end,
    projectionHeadSeq: compiled.projectionHeadSeq,
    source: compiled.source,
  };
  if (node.seq !== undefined) pointer.seqRange = { start: node.seq, end: node.seq };
  if (node.blockId !== undefined) pointer.blockIds = [node.blockId];
  return pointer;
}

export function dedupePointers(pointers: readonly ViewPointer[]): ViewPointer[] {
  const seen = new Set<string>();
  const out: ViewPointer[] = [];
  for (const pointer of pointers) {
    const key = `${pointer.startLine}:${pointer.endLine}:${pointer.blockIds?.join(',') ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pointer);
  }
  return out;
}

export function resolvePointerLines(
  compiled: CompiledTranscript,
  pointer: {
    sessionId?: string;
    startLine: number;
    endLine: number;
    projectionHeadSeq?: number;
  },
  opts: { maxTokens?: number; contextLines?: number } = {},
): PointerResolution {
  const total = compiled.lines.length;
  const context = Math.max(0, Math.floor(opts.contextLines ?? 0));
  const rawStart = Math.floor(Number.isFinite(pointer.startLine) ? pointer.startLine : 1);
  const rawEnd = Math.floor(Number.isFinite(pointer.endLine) ? pointer.endLine : rawStart);
  const start = Math.max(1, Math.min(rawStart - context, rawEnd - context));
  const end = Math.min(total, Math.max(rawEnd + context, start));
  const stale =
    pointer.projectionHeadSeq !== undefined && pointer.projectionHeadSeq !== compiled.projectionHeadSeq;
  const lines = total > 0 ? compiled.lines.slice(Math.max(0, start - 1), Math.max(0, end)) : [];
  let truncated = false;
  let finalLines = lines;
  if (opts.maxTokens !== undefined && opts.maxTokens > 0) {
    const text = lines.join('\n');
    if (countTokens(text) > opts.maxTokens) {
      const ref = `${compiled.sessionId}:L${start}-L${end}`;
      finalLines = truncateTokens(text, opts.maxTokens, ref).split('\n');
      truncated = true;
    }
  }
  return {
    sessionId: compiled.sessionId,
    source: compiled.source,
    projectionHeadSeq: compiled.projectionHeadSeq,
    currentHeadSeq: compiled.projectionHeadSeq,
    startLine: start,
    endLine: end,
    lines: finalLines,
    markdown: finalLines.join('\n'),
    stale,
    truncated,
    redactionCount: compiled.redactionCount,
  };
}

export type { RecallSource };
