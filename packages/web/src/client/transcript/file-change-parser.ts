import { computeLineDiff, parseUnifiedDiff } from './change-extractors/diff-lines.ts';
import {
  cleanPathFromTitle,
  defaultChangeExtractors,
  EDIT_TOOL_NAMES,
  isEditOrWriteTool,
  isExplicitlyNonFileTool,
  normalizeToolName,
} from './change-extractors/extractors.ts';
import { asRecord, PATH_KEYS, pickString } from './change-extractors/partial-json.ts';
import type {
  ChangeExtractor,
  DiffLine,
  FileChangeEntry,
  NormalizedToolCallContext,
  ToolCallBlock,
} from './change-extractors/types.ts';

export type { ChangeExtractor, DiffLine, FileChangeEntry, NormalizedToolCallContext };
export { computeLineDiff, defaultChangeExtractors, isEditOrWriteTool, parseUnifiedDiff };

/**
 * Normalize a `tool_call` block emitted by any coding harness (Claude, Codex,
 * OpenCode, Pi, Agy, ACP) through an extensible pipeline of `ChangeExtractor` plugins.
 */
export function extractFileChangesFromToolCall(
  block: ToolCallBlock,
  extractors: readonly ChangeExtractor[] = defaultChangeExtractors,
): FileChangeEntry[] {
  if (isExplicitlyNonFileTool(block)) return [];

  const allowPartialRecovery = block.kind === 'edit' || EDIT_TOOL_NAMES.has(normalizeToolName(block));
  const inputRec = asRecord(block.input, 0, allowPartialRecovery);
  const resultRec = asRecord(block.result, 0, false);
  const fallbackPath =
    pickString(inputRec, PATH_KEYS) ??
    pickString(resultRec, PATH_KEYS) ??
    block.locations?.[0]?.path ??
    cleanPathFromTitle(block.title);

  const ctx: NormalizedToolCallContext = { block, inputRec, resultRec, fallbackPath };
  for (const extractor of extractors) {
    const entries = extractor.extract(ctx);
    if (entries.length > 0) return entries;
  }
  return [];
}
