/**
 * DIRECT — exercises `packages/runtime/src/views/pointers.ts`
 * (`pointerForNode`, `dedupePointers`, `resolvePointerLines`) and
 * `packages/runtime/src/recall/pointers.ts` (`pointerForSnippet`).
 *
 * State: `lastCase` selects one of 14 pointer scenarios; `caseHolds` records
 * the evaluated result in the action.
 * Bounds: fixed compiled transcript fixture (4 body lines + metadata/seq),
 * projection heads 1..2, context 0..2, maxTokens 0..2.
 * Properties: node pointers preserve 1-based inclusive ranges, seq/block
 * coordinates, head/source; missing ranges yield no pointer; dedupe collapses
 * identical range/block pointers only; resolution applies context clamping to
 * full-view bounds, stale head detection, token truncation, and empty-view
 * handling; snippet pointers prefer an excerpt line match, preserve
 * role/block-range metadata, and fall back to the nearest earlier seq node.
 * Exclusions: transcript IR construction, lowering/formatting, real store.
 */

import { pointerForSnippet } from '../src/recall/pointers.ts';
import type { CompiledTranscript } from '../src/views/ir.ts';
import { dedupePointers, pointerForNode, resolvePointerLines } from '../src/views/pointers.ts';

type CaseId =
  | 'node_range'
  | 'node_range_only'
  | 'node_missing_range'
  | 'dedupe_same'
  | 'dedupe_distinct'
  | 'resolve_context'
  | 'resolve_context_clamped'
  | 'resolve_context_negative'
  | 'resolve_clamp'
  | 'resolve_stale'
  | 'resolve_truncated'
  | 'resolve_empty'
  | 'snippet_match'
  | 'snippet_fallback';

const compiled: CompiledTranscript = {
  sessionId: 's1',
  projectionHeadSeq: 2,
  source: 'dirijen-log',
  nodes: [
    {
      type: 'text',
      content: ['alpha line', 'needle line'],
      searchable: true,
      startLine: 0,
      endLine: 1,
      seq: 1,
      blockId: 'b1',
      role: 'assistant',
    },
    {
      type: 'text',
      content: ['older line'],
      searchable: true,
      startLine: 2,
      endLine: 2,
      seq: 2,
      blockId: 'b2',
      role: 'user',
    },
    {
      type: 'meta',
      content: ['meta'],
      searchable: false,
      startLine: 3,
      endLine: 3,
    },
  ],
  lines: ['line1', 'line2', 'line3', 'line4'],
  irLineCount: 4,
  compactSummary: false,
  redactionCount: 0,
};

const emptyCompiled: CompiledTranscript = {
  ...compiled,
  nodes: [],
  lines: [],
  irLineCount: 0,
};

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'node_range') {
    const pointer = pointerForNode(compiled, {
      startLine: 0,
      endLine: 1,
      seq: 1,
      blockId: 'b1',
    });
    return (
      pointer !== undefined &&
      pointer.sessionId === 's1' &&
      pointer.view === 'full' &&
      pointer.startLine === 1 &&
      pointer.endLine === 2 &&
      pointer.projectionHeadSeq === 2 &&
      pointer.seqRange?.start === 1 &&
      pointer.seqRange.end === 1 &&
      pointer.blockIds?.join(',') === 'b1'
    );
  }
  if (id === 'node_range_only') {
    const pointer = pointerForNode(compiled, { startLine: 2, endLine: 2 });
    return (
      pointer !== undefined &&
      pointer.startLine === 3 &&
      pointer.endLine === 3 &&
      pointer.seqRange === undefined &&
      pointer.blockIds === undefined
    );
  }
  if (id === 'node_missing_range') {
    return (
      pointerForNode(compiled, { startLine: 1 }) === undefined &&
      pointerForNode(compiled, { endLine: 1 }) === undefined
    );
  }
  if (id === 'dedupe_same') {
    const a = pointerForNode(compiled, { startLine: 0, endLine: 1, blockId: 'b1' });
    const b = pointerForNode(compiled, { startLine: 0, endLine: 1, blockId: 'b1' });
    if (a === undefined || b === undefined) return false;
    return dedupePointers([a, b, a]).length === 1;
  }
  if (id === 'dedupe_distinct') {
    const a = pointerForNode(compiled, { startLine: 0, endLine: 1, blockId: 'b1' });
    const b = pointerForNode(compiled, { startLine: 0, endLine: 1, blockId: 'b2' });
    const c = pointerForNode(compiled, { startLine: 1, endLine: 2, blockId: 'b1' });
    if (a === undefined || b === undefined || c === undefined) return false;
    return dedupePointers([a, b, c]).length === 3;
  }
  if (id === 'resolve_context') {
    const res = resolvePointerLines(
      compiled,
      { sessionId: 's1', startLine: 3, endLine: 4, projectionHeadSeq: 2 },
      { contextLines: 1 },
    );
    return (
      res.startLine === 2 &&
      res.endLine === 4 &&
      res.lines.join('|') === 'line2|line3|line4' &&
      res.stale === false &&
      res.truncated === false
    );
  }
  if (id === 'resolve_context_clamped') {
    const res = resolvePointerLines(
      compiled,
      { sessionId: 's1', startLine: 1, endLine: 2, projectionHeadSeq: 2 },
      { contextLines: 2 },
    );
    return (
      res.startLine === 1 &&
      res.endLine === 4 &&
      res.lines.join('|') === 'line1|line2|line3|line4' &&
      res.stale === false &&
      res.truncated === false
    );
  }
  if (id === 'resolve_context_negative') {
    const res = resolvePointerLines(
      compiled,
      { sessionId: 's1', startLine: 3, endLine: 4, projectionHeadSeq: 2 },
      { contextLines: -2 },
    );
    return (
      res.startLine === 3 && res.endLine === 4 && res.lines.join('|') === 'line3|line4' && res.stale === false
    );
  }
  if (id === 'resolve_clamp') {
    const res = resolvePointerLines(compiled, {
      sessionId: 's1',
      startLine: -5,
      endLine: 999,
      projectionHeadSeq: 2,
    });
    return res.startLine === 1 && res.endLine === 4 && res.lines.length === 4;
  }
  if (id === 'resolve_stale') {
    const res = resolvePointerLines(compiled, {
      sessionId: 's1',
      startLine: 1,
      endLine: 1,
      projectionHeadSeq: 1,
    });
    return res.stale && res.projectionHeadSeq === 2 && res.currentHeadSeq === 2;
  }
  if (id === 'resolve_truncated') {
    const res = resolvePointerLines(
      compiled,
      { sessionId: 's1', startLine: 1, endLine: 4, projectionHeadSeq: 2 },
      { maxTokens: 1 },
    );
    return res.truncated && res.markdown.includes('s1:L1-L4');
  }
  if (id === 'resolve_empty') {
    const res = resolvePointerLines(emptyCompiled, {
      sessionId: 's1',
      startLine: 1,
      endLine: 2,
      projectionHeadSeq: 2,
    });
    return res.lines.length === 0 && res.markdown === '' && res.stale === false;
  }
  if (id === 'snippet_match') {
    const located = pointerForSnippet(compiled, 2, '…needle line…');
    return (
      located.blockType === 'text' &&
      located.role === 'assistant' &&
      located.line === 2 &&
      located.blockRange?.startLine === 1 &&
      located.blockRange.endLine === 2 &&
      located.pointer?.startLine === 1 &&
      located.pointer.endLine === 2
    );
  }
  const located = pointerForSnippet(compiled, 2, 'missing excerpt');
  return (
    located.blockType === 'text' &&
    located.role === 'user' &&
    located.line === 3 &&
    located.blockRange?.startLine === 3 &&
    located.blockRange.endLine === 3 &&
    located.pointer?.projectionHeadSeq === 2
  );
};

export const checkViewsPointerCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const viewsPointerCasesHold = () => lastCase === 'none' || caseHolds;
