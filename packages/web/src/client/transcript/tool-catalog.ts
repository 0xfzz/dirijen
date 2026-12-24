import type { Block } from '@dirijen/web-sdk';

export type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
export type ToolKind = NonNullable<ToolCallBlock['kind']>;
export type ToolTitlePolicy = 'file' | 'command';

export interface ToolKindRule {
  readonly kind: ToolKind;
  readonly exact?: readonly string[] | undefined;
  readonly includes?: readonly string[] | undefined;
}

interface ToolGroup {
  readonly names: readonly string[];
  readonly kind: ToolKind;
  readonly label?: string;
  readonly editOrWrite?: true;
  readonly nonFileChange?: true;
}

/**
 * Single vocabulary for canonical tool labels, kinds, file-change membership,
 * and title/preview behavior. Adapter-specific payload shape extractors live in
 * contributions; host code only consumes this generic catalog.
 */
const TOOL_GROUPS: readonly ToolGroup[] = [
  { names: ['read', 'read_file', 'view', 'view_file'], kind: 'read', label: 'Read' },
  { names: ['view_file_outline', 'view_outline'], kind: 'read', label: 'Outline' },
  { names: ['view_code_item'], kind: 'read', label: 'Symbol' },
  { names: ['ls', 'list', 'list_dir', 'list_files'], kind: 'read', label: 'List' },
  {
    names: [
      'edit',
      'edit_file',
      'multiedit',
      'multi_edit',
      'replace_file_content',
      'multi_replace_file_content',
      'str_replace',
      'str_replace_editor',
      'update_file',
    ],
    kind: 'edit',
    label: 'Edit',
    editOrWrite: true,
  },
  {
    names: ['write', 'write_file', 'write_to_file', 'create_file'],
    kind: 'edit',
    label: 'Write',
    editOrWrite: true,
  },
  { names: ['notebookedit', 'notebook_edit'], kind: 'edit', label: 'Notebook', editOrWrite: true },
  { names: ['apply_patch', 'patch'], kind: 'edit', label: 'Patch', editOrWrite: true },
  { names: ['delete', 'delete_file', 'remove_file', 'rm'], kind: 'delete', label: 'Delete' },
  { names: ['move', 'move_file', 'rename', 'rename_file', 'mv'], kind: 'move', label: 'Move' },
  {
    names: ['bash', 'bash_execution', 'shell', 'run_command', 'powershell', 'sh', 'exec', 'terminal'],
    kind: 'execute',
    label: 'Shell',
  },
  { names: ['monitor_command'], kind: 'execute', label: 'Monitor' },
  {
    names: ['shell_output', 'task_output', 'monitor_events'],
    kind: 'other',
    label: 'Shell output',
    nonFileChange: true,
  },
  { names: ['shell_tasks'], kind: 'other', label: 'Shell tasks', nonFileChange: true },
  { names: ['kill_shell', 'task_stop'], kind: 'other', label: 'Stop task', nonFileChange: true },
  { names: ['command_status', 'send_command_input', 'read_terminal'], kind: 'execute' },
  { names: ['grep', 'grep_search'], kind: 'search', label: 'Search' },
  { names: ['glob', 'find', 'find_by_name'], kind: 'search', label: 'Find' },
  { names: ['web_search', 'search_web', 'websearch'], kind: 'search', label: 'Web search' },
  { names: ['web_fetch', 'webfetch', 'fetch', 'read_url_content'], kind: 'fetch', label: 'Fetch' },
  { names: ['task', 'agent'], kind: 'other', label: 'Agent', nonFileChange: true },
  { names: ['agent_output'], kind: 'other', label: 'Subagent output', nonFileChange: true },
  { names: ['invoke_subagent'], kind: 'other', label: 'Agent', nonFileChange: true },
  {
    names: ['manage_subagents', 'collabAgentToolCall'],
    kind: 'other',
    label: 'Manage agents',
    nonFileChange: true,
  },
  { names: ['todowrite', 'todo_write'], kind: 'think', label: 'Plan', nonFileChange: true },
  { names: ['ask_question'], kind: 'other', label: 'Question', nonFileChange: true },
];

const TOOL_BY_NAME = new Map<string, ToolGroup>();
for (const group of TOOL_GROUPS) {
  for (const name of group.names) TOOL_BY_NAME.set(name, group);
}

/** Generic token fallback for unknown tool identifiers not present in the catalog. */
export const DEFAULT_TOOL_KIND_RULES: readonly ToolKindRule[] = [
  { kind: 'think', includes: ['todo', 'plan'] },
  {
    kind: 'execute',
    exact: ['sh', 'exec'],
    includes: ['command', 'bash', 'shell', 'terminal'],
  },
  { kind: 'search', includes: ['grep', 'find', 'glob', 'search'] },
  { kind: 'delete', exact: ['rm'], includes: ['delete', 'remove', 'unlink'] },
  { kind: 'move', exact: ['mv'], includes: ['move', 'rename'] },
  { kind: 'read', exact: ['ls', 'list'], includes: ['view', 'read', 'list_dir', 'list_files'] },
  { kind: 'edit', includes: ['edit', 'write', 'replace', 'patch'] },
  { kind: 'fetch', includes: ['url', 'web', 'fetch'] },
];

export const NON_FILE_CHANGE_KINDS: ReadonlySet<ToolKind> = new Set([
  'read',
  'search',
  'execute',
  'fetch',
  'think',
]);

export const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(
  TOOL_GROUPS.filter((group) => group.editOrWrite === true).flatMap((group) => group.names),
);

export const NON_FILE_CHANGE_TOOL_NAMES: ReadonlySet<string> = new Set(
  TOOL_GROUPS.filter(
    (group) => group.nonFileChange === true || NON_FILE_CHANGE_KINDS.has(group.kind),
  ).flatMap((group) => group.names),
);

export function normalizeToolName(block: { readonly name: string }): string {
  return normalizeToolNameString(block.name);
}

export function normalizeToolNameString(name: string): string {
  const raw = name.toLowerCase();
  return raw.split(/[./:]/).pop() ?? raw;
}

function descriptorFor(name: string): ToolGroup | undefined {
  const lower = name.toLowerCase();
  return TOOL_BY_NAME.get(lower) ?? TOOL_BY_NAME.get(normalizeToolNameString(lower));
}

export function resolvedKind(
  kind: ToolKind | undefined,
  name: string,
  rules: readonly ToolKindRule[] = DEFAULT_TOOL_KIND_RULES,
): ToolKind {
  if (kind !== undefined) return kind;
  if (rules === DEFAULT_TOOL_KIND_RULES) {
    const descriptor = descriptorFor(name);
    if (descriptor !== undefined) return descriptor.kind;
  }
  const lower = name.toLowerCase();
  for (const rule of rules) {
    if (rule.exact?.includes(lower)) return rule.kind;
    if (rule.includes?.some((token) => lower.includes(token))) return rule.kind;
  }
  return 'other';
}

/** Human-readable canonical label for a tool identifier. */
export function formatToolAction(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') return 'Tool';
  const descriptor = descriptorFor(trimmed);
  if (descriptor?.label !== undefined) return descriptor.label;
  if (descriptor !== undefined) return trimmed;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('mcp__')) {
    const parts = trimmed.slice(5).split('__').filter(Boolean);
    if (parts.length >= 2) return `${parts[0]} / ${parts.slice(1).join('_')}`;
  }
  if (lower.startsWith('mcp:')) {
    const parts = trimmed.slice(4).split(':').filter(Boolean);
    if (parts.length >= 2) return `${parts[0]} / ${parts.slice(1).join(':')}`;
  }
  if (trimmed.includes('/') && !trimmed.startsWith('/')) {
    const slashIdx = trimmed.indexOf('/');
    const server = trimmed.slice(0, slashIdx).trim();
    const tool = trimmed.slice(slashIdx + 1).trim();
    if (server !== '' && tool !== '') return `${server} / ${tool}`;
  }
  return trimmed;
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
export const DEFAULT_PREVIEW_KEYS = [
  'AbsolutePath',
  'Path',
  'TargetFile',
  'targetFile',
  'file_path',
  'filePath',
  'notebook_path',
  'DirectoryPath',
  'directory_path',
  'path',
  'filepath',
  'CommandLine',
  'command',
  'cmd',
  'SearchPath',
  'SearchDirectory',
  'Query',
  'query',
  'pattern',
  'Pattern',
  'Url',
  'url',
  'toolSummary',
  'Description',
  'description',
  'skill',
  'subagent_type',
  'agent_id',
  'taskId',
  'task_id',
  'processId',
  'process_id',
  'title',
  'prompt',
  'question',
] as const;

const PREVIEW_KEYS_BY_KIND: Partial<Record<ToolKind, readonly string[]>> = {
  execute: EXECUTE_PREVIEW_KEYS,
  search: SEARCH_PREVIEW_KEYS,
  fetch: FETCH_PREVIEW_KEYS,
};

export function previewKeysFor(kind: ToolKind | undefined, name: string | undefined): readonly string[] {
  const k = name !== undefined ? resolvedKind(kind, name) : kind;
  return (k !== undefined ? PREVIEW_KEYS_BY_KIND[k] : undefined) ?? DEFAULT_PREVIEW_KEYS;
}

const TITLE_POLICY_BY_KIND: Partial<Record<ToolKind, ToolTitlePolicy>> = {
  read: 'file',
  edit: 'file',
  delete: 'file',
  move: 'file',
  execute: 'command',
};

export function titlePolicyFor(kind: ToolKind): ToolTitlePolicy | undefined {
  return TITLE_POLICY_BY_KIND[kind];
}
