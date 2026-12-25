/**
 * Shared exhaustive tool descriptors (pure metadata; no React/UI imports).
 *
 * Canonical tool presentation (label/summary/icon-id/body-id/file-change
 * membership), legacy tool-kind mapping (summary labels/preview keys/title
 * policy), and activity summary labels all derive from these two tables.
 * `tool-presenter.ts` resolves the icon/body ids to React components; the pure
 * metadata table stays importable by segmenters and formal models.
 */
import type { Block, ToolFact, ToolOperation } from '@dirijen/web-sdk';
import { lookupDescriptor, lookupDescriptorOrUndefined } from './descriptor-utils.ts';

export type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
export type ToolKind = NonNullable<ToolCallBlock['kind']>;
export type ToolTitlePolicy = 'file' | 'command';
export type ExitCodeBadgeVariant = 'success-subtle' | 'destructive-subtle';

export type ToolIconId =
  | 'file-text'
  | 'file-plus'
  | 'pencil'
  | 'trash'
  | 'arrows-left-right'
  | 'list-bullets'
  | 'magnifying-glass'
  | 'terminal'
  | 'globe'
  | 'list-checks'
  | 'question'
  | 'users-three'
  | 'image'
  | 'plugs'
  | 'wrench';

export type ToolBodyId =
  | 'read'
  | 'file-change'
  | 'search'
  | 'shell'
  | 'fetch'
  | 'agent'
  | 'media'
  | 'generic';

export interface ToolOperationDescriptor {
  readonly operation: ToolOperation;
  readonly label: string;
  /** Concise lowercase label used in collapsed activity summaries. */
  readonly summaryLabel: string;
  readonly icon: ToolIconId;
  readonly body: ToolBodyId;
  readonly fileChange: boolean;
}

export const TOOL_OPERATION_DESCRIPTORS: Readonly<Record<ToolOperation, ToolOperationDescriptor>> = {
  read: {
    operation: 'read',
    label: 'Read',
    summaryLabel: 'read',
    icon: 'file-text',
    body: 'read',
    fileChange: false,
  },
  write: {
    operation: 'write',
    label: 'Write',
    summaryLabel: 'write',
    icon: 'file-plus',
    body: 'file-change',
    fileChange: true,
  },
  edit: {
    operation: 'edit',
    label: 'Edit',
    summaryLabel: 'edit',
    icon: 'pencil',
    body: 'file-change',
    fileChange: true,
  },
  delete: {
    operation: 'delete',
    label: 'Delete',
    summaryLabel: 'delete',
    icon: 'trash',
    body: 'file-change',
    fileChange: true,
  },
  move: {
    operation: 'move',
    label: 'Move',
    summaryLabel: 'move',
    icon: 'arrows-left-right',
    body: 'file-change',
    fileChange: true,
  },
  list: {
    operation: 'list',
    label: 'List',
    summaryLabel: 'list',
    icon: 'list-bullets',
    body: 'search',
    fileChange: false,
  },
  search: {
    operation: 'search',
    label: 'Search',
    summaryLabel: 'search',
    icon: 'magnifying-glass',
    body: 'search',
    fileChange: false,
  },
  shell: {
    operation: 'shell',
    label: 'Shell',
    summaryLabel: 'shell',
    icon: 'terminal',
    body: 'shell',
    fileChange: false,
  },
  fetch: {
    operation: 'fetch',
    label: 'Fetch',
    summaryLabel: 'fetch',
    icon: 'globe',
    body: 'fetch',
    fileChange: false,
  },
  web_search: {
    operation: 'web_search',
    label: 'Web search',
    summaryLabel: 'web search',
    icon: 'globe',
    body: 'fetch',
    fileChange: false,
  },
  plan: {
    operation: 'plan',
    label: 'Plan',
    summaryLabel: 'plan',
    icon: 'list-checks',
    body: 'agent',
    fileChange: false,
  },
  question: {
    operation: 'question',
    label: 'Question',
    summaryLabel: 'question',
    icon: 'question',
    body: 'agent',
    fileChange: false,
  },
  agent: {
    operation: 'agent',
    label: 'Agent',
    summaryLabel: 'agent',
    icon: 'users-three',
    body: 'agent',
    fileChange: false,
  },
  media: {
    operation: 'media',
    label: 'Media',
    summaryLabel: 'media',
    icon: 'image',
    body: 'media',
    fileChange: false,
  },
  mcp: {
    operation: 'mcp',
    label: 'MCP',
    summaryLabel: 'mcp',
    icon: 'plugs',
    body: 'generic',
    fileChange: false,
  },
  other: {
    operation: 'other',
    label: 'Tool',
    summaryLabel: 'other',
    icon: 'wrench',
    body: 'generic',
    fileChange: false,
  },
};

export function toolOperationDescriptor(operation: ToolOperation): ToolOperationDescriptor {
  return lookupDescriptor(TOOL_OPERATION_DESCRIPTORS, operation, 'tool operation');
}

/** Lenient lookup for wire payloads that may carry an unknown future operation. */
export function resolveToolOperationDescriptor(operation: string): ToolOperationDescriptor {
  return (
    lookupDescriptorOrUndefined(TOOL_OPERATION_DESCRIPTORS, operation) ?? TOOL_OPERATION_DESCRIPTORS.other
  );
}

export function toolOperationSummaryLabel(operation: ToolOperation): string {
  return toolOperationDescriptor(operation).summaryLabel;
}

const EXECUTE_PREVIEW_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'Description',
  'description',
  'toolSummary',
] as const;
const SEARCH_PREVIEW_KEYS = [
  'Query',
  'query',
  'pattern',
  'Pattern',
  'regex',
  'Regex',
  'glob',
  'Glob',
  'SearchPath',
  'SearchDirectory',
  'DirectoryPath',
  'directory_path',
  'path',
] as const;
const FETCH_PREVIEW_KEYS = ['Url', 'url', 'uri', 'Query', 'query'] as const;

export interface ToolKindDescriptor {
  readonly kind: ToolKind;
  readonly summaryLabel: string;
  /** Legacy mapping from protocol ToolKind to canonical ToolOperation. */
  readonly operation: ToolOperation;
  readonly nonFileChange: boolean;
  readonly previewKeys?: readonly string[];
  readonly titlePolicy?: ToolTitlePolicy;
}

export const TOOL_KIND_DESCRIPTORS: Readonly<Record<ToolKind, ToolKindDescriptor>> = {
  read: {
    kind: 'read',
    summaryLabel: 'read',
    operation: 'read',
    nonFileChange: true,
    titlePolicy: 'file',
  },
  edit: {
    kind: 'edit',
    summaryLabel: 'edit',
    operation: 'edit',
    nonFileChange: false,
    titlePolicy: 'file',
  },
  delete: {
    kind: 'delete',
    summaryLabel: 'delete',
    operation: 'delete',
    nonFileChange: false,
    titlePolicy: 'file',
  },
  move: {
    kind: 'move',
    summaryLabel: 'move',
    operation: 'move',
    nonFileChange: false,
    titlePolicy: 'file',
  },
  search: {
    kind: 'search',
    summaryLabel: 'search',
    operation: 'search',
    nonFileChange: true,
    previewKeys: SEARCH_PREVIEW_KEYS,
  },
  execute: {
    kind: 'execute',
    summaryLabel: 'shell',
    operation: 'shell',
    nonFileChange: true,
    previewKeys: EXECUTE_PREVIEW_KEYS,
    titlePolicy: 'command',
  },
  think: {
    kind: 'think',
    summaryLabel: 'plan',
    operation: 'plan',
    nonFileChange: true,
  },
  fetch: {
    kind: 'fetch',
    summaryLabel: 'fetch',
    operation: 'fetch',
    nonFileChange: true,
    previewKeys: FETCH_PREVIEW_KEYS,
  },
  other: {
    kind: 'other',
    summaryLabel: 'other',
    operation: 'other',
    nonFileChange: false,
  },
};

export function toolKindDescriptor(kind: ToolKind): ToolKindDescriptor {
  return lookupDescriptor(TOOL_KIND_DESCRIPTORS, kind, 'tool kind');
}

export function toolKindSummaryLabel(kind: ToolKind): string {
  return toolKindDescriptor(kind).summaryLabel;
}

const EXIT_FACT_LABEL_RE = /^exit(\s*code)?$/i;

/** True when a tool fact labels a process exit/status code. */
export function isExitFact(fact: ToolFact): boolean {
  return EXIT_FACT_LABEL_RE.test(fact.label.trim()) || /^status\s*code$/i.test(fact.label.trim());
}

/** First exit-code fact value from a canonical tool activity, if present. */
export function parseExitFact(facts: readonly ToolFact[]): string | undefined {
  return facts.find(isExitFact)?.value;
}

/** Badge tone for an exit code: zero succeeds, every other value is destructive. */
export function exitCodeBadgeVariant(exitCode: string): ExitCodeBadgeVariant {
  return /^0$/.test(exitCode.trim()) ? 'success-subtle' : 'destructive-subtle';
}
