/**
 * Pure unified-diff line counting (no `diff` library dependency) so both the
 * tool normalizers and TLA-ts models can share one implementation.
 */
import type { ToolFileChange } from '@dirijen/protocol/adapter';

export function summarizeUnifiedDiff(unified: string): { addedLines: number; removedLines: number } {
  let addedLines = 0;
  let removedLines = 0;
  for (const line of unified.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) addedLines += 1;
    else if (line.startsWith('-')) removedLines += 1;
  }
  return { addedLines, removedLines };
}

/** Build the canonical edit change for a supplied unified diff. */
export function changeFromUnifiedDiff(path: string, unified: string): ToolFileChange {
  return {
    path,
    change: 'edit',
    unified,
    ...summarizeUnifiedDiff(unified),
  };
}
