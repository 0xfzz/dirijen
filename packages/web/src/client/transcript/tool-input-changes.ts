import type { ToolActivity, ToolFileChange, ToolSubject } from '@dirijen/web-sdk';
import { asRecord, pickString } from './change-extractors/partial-json.ts';
import type { DiffLine } from './change-extractors/types.ts';
import { extractFileChangesFromToolCall } from './file-change-parser.ts';
import { resolvedKind } from './tool-catalog.ts';
import type { ToolCallBlock } from './tool-descriptors.ts';

const COMMAND_KEYS = ['command', 'cmd', 'CommandLine'] as const;

/** One-line unified text (`+`/`-`/` ` prefixed) that the file-change surface already renders. */
function unifiedFromLines(lines: readonly DiffLine[]): string {
  return lines
    .flatMap((line) => {
      if (line.kind === 'add') return [`+${line.text}`];
      if (line.kind === 'remove') return [`-${line.text}`];
      if (line.kind === 'context') return [` ${line.text}`];
      return [];
    })
    .join('\n');
}

/**
 * File changes read from a tool call's own input (`old_string`/`new_string`,
 * `content`, ...) for harnesses that send no canonical `activity.changes`.
 */
export function toolInputFileChanges(block: ToolCallBlock): ToolFileChange[] {
  return extractFileChangesFromToolCall(block).map((entry) => {
    const isWrite = entry.mode === 'write';
    const unified = isWrite
      ? (entry.content ?? '')
          .split('\n')
          .map((line) => `+${line}`)
          .join('\n')
      : unifiedFromLines(entry.diffLines ?? []);
    return {
      path: entry.path,
      change: isWrite ? 'create' : 'edit',
      unified,
      addedLines: entry.addedLines,
      removedLines: entry.removedLines,
    };
  });
}

/** The command a shell call ran, from its input, when the harness sent no subject. */
export function inferToolSubject(block: ToolCallBlock): ToolSubject | undefined {
  const command = pickString(asRecord(block.input, 0, false), COMMAND_KEYS);
  if (command === undefined || command.trim() === '') return undefined;
  return { type: 'command', command };
}

/**
 * The protocol leaves vendor tool names to adapters. Fill that gap for raw
 * `Edit`/`Bash`-style blocks so the canonical operation (edit, shell) is right.
 */
export function withCanonicalHints(block: ToolCallBlock): ToolCallBlock {
  const kind = block.kind ?? resolvedKind(undefined, block.name);
  const subject = block.activity?.subject ?? inferToolSubject(block);
  if (subject === undefined) return { ...block, kind };
  const activity: ToolActivity = {
    operation: block.activity?.operation ?? 'other',
    ...block.activity,
    subject,
  };
  return { ...block, kind, activity };
}
