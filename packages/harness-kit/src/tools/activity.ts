/**
 * Transport-neutral tool normalization: canonical activity builders, content
 * extraction (text/diff/media), file-change extraction, and per-adapter mapper
 * contracts. Nothing here knows a specific harness; adapters supply their own
 * name tables through `ToolNormalizerSpec`.
 */
import type {
  ToolActivity,
  ToolFact,
  ToolFileChange,
  ToolKind,
  ToolOperation,
  ToolSubject,
} from '@dirijen/protocol/adapter';
import { isMeaningfulToolValue } from '@dirijen/protocol/adapter';

const OPERATION_BY_KIND: Readonly<Record<ToolKind, ToolOperation>> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'shell',
  think: 'plan',
  fetch: 'fetch',
  other: 'other',
};

export function operationForKind(kind: ToolKind | undefined): ToolOperation | undefined {
  return kind === undefined ? undefined : OPERATION_BY_KIND[kind];
}

export function subjectFromLocations(
  locations: readonly { path: string; line?: number }[] | undefined,
): ToolSubject | undefined {
  if (!locations || locations.length === 0) return undefined;
  if (locations.length === 1) {
    const location = locations[0];
    if (location === undefined) return undefined;
    return {
      type: 'file',
      path: location.path,
      ...(location.line !== undefined ? { line: location.line } : {}),
    };
  }
  return { type: 'files', paths: locations.map((location) => location.path) };
}

export function buildToolActivity(parts: {
  operation: ToolOperation;
  label?: string | undefined;
  nativeName?: string | undefined;
  subject?: ToolSubject | undefined;
  input?: unknown;
  facts?: ToolFact[] | undefined;
  changes?: ToolFileChange[] | undefined;
  content?: ToolActivity['content'] | undefined;
  error?: string | undefined;
}): ToolActivity {
  return {
    operation: parts.operation,
    ...(parts.label !== undefined && parts.label !== '' ? { label: parts.label } : {}),
    ...(parts.nativeName !== undefined && parts.nativeName !== '' ? { nativeName: parts.nativeName } : {}),
    ...(parts.subject !== undefined && parts.subject.type !== 'none' ? { subject: parts.subject } : {}),
    ...(parts.input !== undefined && isMeaningfulToolValue(parts.input, { emptyArrayIsMeaningful: true })
      ? { input: parts.input }
      : {}),
    ...(parts.facts !== undefined && parts.facts.length > 0 ? { facts: parts.facts } : {}),
    ...(parts.changes !== undefined && parts.changes.length > 0 ? { changes: parts.changes } : {}),
    ...(parts.content !== undefined && parts.content.length > 0 ? { content: parts.content } : {}),
    ...(parts.error !== undefined && parts.error !== '' ? { error: parts.error } : {}),
  };
}

export {
  summarizeUnifiedDiff,
  toolFileChangesFromInput,
  toolFileChangesFromResult,
  unifiedDiffFor,
} from './changes.ts';
export {
  containsInlineMedia,
  extractToolContent,
  readableContentText,
  redactInlineBinary,
} from './content.ts';
