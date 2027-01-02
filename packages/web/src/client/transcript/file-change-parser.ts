import type { Block, ToolFileChange } from '@dirijen/web-sdk';
import {
  computeLineDiff,
  makeEditEntry,
  makeWriteEntry,
  parseUnifiedDiff,
  splitLines,
} from './change-extractors/diff-lines.ts';
import {
  activeChangeExtractors,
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

type DiffBlock = Extract<Block, { type: 'diff' }>;

export type { ChangeExtractor, DiffLine, FileChangeEntry, NormalizedToolCallContext };
export { computeLineDiff, defaultChangeExtractors, isEditOrWriteTool, parseUnifiedDiff };

/**
 * Normalize one canonical `ToolFileChange` into a renderable `FileChangeEntry`.
 * Handles unified diffs, bare `+/-` snippets, and create/edit fallbacks.
 */
export function fileChangeEntryFromToolChange(change: ToolFileChange): FileChangeEntry | undefined {
  const unified = change.unified ?? '';
  if (change.change === 'create') {
    const parsed = unified === '' ? [] : parseUnifiedDiff(unified);
    const content =
      parsed.length > 0
        ? parsed
            .filter((line) => line.kind === 'add')
            .map((line) => line.text)
            .join('\n')
        : splitLines(unified)
            .map((line) => (line.startsWith('+') ? line.slice(1) : line))
            .join('\n');
    const entry = makeWriteEntry(change.path, content);
    return {
      ...entry,
      addedLines: change.addedLines ?? entry.addedLines,
      removedLines: change.removedLines ?? entry.removedLines,
    };
  }
  if (unified === '') return undefined;
  const parsed = parseUnifiedDiff(unified);
  if (parsed.length === 0) {
    const raw = splitLines(unified);
    if (raw.length === 0) return undefined;
    const bare: DiffLine[] = raw.map((line) => {
      if (line.startsWith('+')) return { kind: 'add', text: line.slice(1) };
      if (line.startsWith('-')) return { kind: 'remove', text: line.slice(1) };
      return { kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line };
    });
    const entry = makeEditEntry(change.path, bare);
    return {
      ...entry,
      addedLines: change.addedLines ?? entry.addedLines,
      removedLines: change.removedLines ?? entry.removedLines,
    };
  }
  const entry = makeEditEntry(change.path, parsed);
  return {
    ...entry,
    addedLines: change.addedLines ?? entry.addedLines,
    removedLines: change.removedLines ?? entry.removedLines,
  };
}

/** Convert sibling `diff` blocks linked to a `tool_call` via `toolId` into `FileChangeEntry[]`. */
export function fileChangesFromDiffBlocks(diffs: readonly DiffBlock[] | undefined): FileChangeEntry[] {
  if (!diffs || diffs.length === 0) return [];
  const entries: FileChangeEntry[] = [];
  for (const diff of diffs) {
    const unified = diff.unified ?? '';
    if (unified !== '') {
      const parsed = parseUnifiedDiff(unified);
      if (parsed.length > 0) {
        const isPureCreate =
          diff.change === 'create' &&
          parsed.some((line) => line.kind === 'add') &&
          parsed.every((line) => line.kind === 'add' || line.kind === 'hunk' || line.kind === 'meta');
        if (isPureCreate) {
          entries.push(
            makeWriteEntry(
              diff.path,
              parsed
                .filter((line) => line.kind === 'add')
                .map((line) => line.text)
                .join('\n'),
            ),
          );
          continue;
        }
        entries.push(makeEditEntry(diff.path, parsed));
        continue;
      }

      // Some diff producers emit `+line` / `-line` diff snippets without `@@` headers.
      const rawLines = splitLines(unified);
      if (rawLines.length > 0) {
        if (diff.change === 'create') {
          entries.push(
            makeWriteEntry(
              diff.path,
              rawLines.map((line) => (line.startsWith('+') ? line.slice(1) : line)).join('\n'),
            ),
          );
          continue;
        }
        const bareLines: DiffLine[] = rawLines.map((line) => {
          if (line.startsWith('+')) return { kind: 'add', text: line.slice(1) };
          if (line.startsWith('-')) return { kind: 'remove', text: line.slice(1) };
          return { kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line };
        });
        entries.push(makeEditEntry(diff.path, bareLines));
        continue;
      }
    }
    if (diff.change === 'create') {
      entries.push(makeWriteEntry(diff.path, ''));
    } else {
      entries.push(makeEditEntry(diff.path, []));
    }
  }
  return entries;
}

/**
 * Normalize a `tool_call` block through an extensible pipeline of `ChangeExtractor` plugins.
 */
export function extractFileChangesFromToolCall(
  block: ToolCallBlock,
  extractors: readonly ChangeExtractor[] = activeChangeExtractors(),
  linkedDiffs?: readonly DiffBlock[],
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
  return fileChangesFromDiffBlocks(linkedDiffs);
}
