import type { Block } from '../../../shared/api.ts';
import type { UnifiedDiffLine } from '../../lib/engines/diff.ts';

export type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
export type DiffLine = UnifiedDiffLine;

export interface FileChangeEntry {
  mode: 'edit' | 'write' | 'diff';
  path: string;
  language: string;
  diffLines?: readonly DiffLine[] | undefined;
  content?: string | undefined;
  addedLines: number;
  removedLines: number;
}

export interface NormalizedToolCallContext {
  readonly block: ToolCallBlock;
  readonly inputRec: Record<string, unknown> | undefined;
  readonly resultRec: Record<string, unknown> | undefined;
  readonly fallbackPath: string | undefined;
}

/**
 * Pluggable extractor mapping a normalized tool-call context into typed file changes.
 */
export interface ChangeExtractor {
  readonly id: string;
  readonly extract: (ctx: NormalizedToolCallContext) => FileChangeEntry[];
}
