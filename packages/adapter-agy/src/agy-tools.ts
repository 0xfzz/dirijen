/**
 * Antigravity (`agy`) native tool names -> canonical tool activity. ACP already
 * carries `kind` for most calls; this table covers its own tool labels.
 */
import {
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import type { ToolActivityInput, ToolOperation } from '@dirijen/protocol/adapter';
import { formatMcpToolName, isMcpToolName } from '@dirijen/protocol/adapter';

const BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  read_file: { operation: 'read', label: 'Read' },
  view_file: { operation: 'read', label: 'Read' },
  view_file_outline: { operation: 'read', label: 'Outline' },
  write_file: { operation: 'write', label: 'Write' },
  write_to_file: { operation: 'write', label: 'Write' },
  edit_file: { operation: 'edit', label: 'Edit' },
  replace_file_content: { operation: 'edit', label: 'Edit' },
  run_command: { operation: 'shell', label: 'Shell' },
  grep_search: { operation: 'search', label: 'Search' },
  find_by_name: { operation: 'search', label: 'Find' },
  list_dir: { operation: 'list', label: 'List' },
  ask_question: { operation: 'question', label: 'Question' },
  read_url_content: { operation: 'fetch', label: 'Fetch' },
  search_web: { operation: 'web_search', label: 'Web search' },
};

function operationFromTitle(title: string | undefined): ToolOperation | undefined {
  if (title === undefined) return undefined;
  const lower = title.toLowerCase();
  if (lower.startsWith('file ') || lower.startsWith('read ')) return 'read';
  if (lower.startsWith('run ')) return undefined;
  if (lower.startsWith('write ') || lower.startsWith('create ')) return 'write';
  if (lower.startsWith('edit ') || lower.startsWith('patch ')) return 'edit';
  if (lower.startsWith('search ')) return 'search';
  return undefined;
}

const AGY_SUBJECT_KEYS: Partial<ToolSubjectKeyAliases> = {
  path: ['Path', 'TargetFile', 'AbsolutePath', 'file_path', 'filePath', 'path'],
  command: ['CommandLine', 'command', 'cmd'],
  query: ['Query', 'query', 'pattern'],
  searchPath: ['SearchPath', 'Path', 'path', 'directory'],
  glob: ['Glob', 'glob'],
  url: ['Url', 'url', 'URL', 'uri'],
  agentId: ['agentId', 'agent_id', 'subagent_type'],
  agentTitle: ['description', 'title', 'prompt'],
  question: ['question', 'Question'],
  questions: ['questions', 'Questions'],
  listPath: ['Path', 'path', 'directory', 'dir'],
};

export const agyToolFormat: ToolPayloadFormat = {
  name: 'agy',
  keys: {
    path: ['Path', 'TargetFile', 'AbsolutePath', 'file_path', 'filePath', 'path'],
    oldText: [
      'Target',
      'TargetContent',
      'old_string',
      'oldText',
      'old_str',
      'old_content',
      'oldContent',
      'before',
    ],
    newText: [
      'Replacement',
      'ReplacementContent',
      'new_string',
      'newText',
      'new_str',
      'new_content',
      'newContent',
      'after',
    ],
    writeContent: ['CodeContent', 'code_content', 'content', 'new_source'],
    diffText: ['diff', 'unified', 'patch'],
  },
  subjectKeys: AGY_SUBJECT_KEYS,
};

export const agyToolFormats: readonly ToolPayloadFormat[] = [agyToolFormat];

export const agyTools: ToolNormalizerSpec = {
  classify({ name, title }) {
    if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
    if (isMcpToolName(name) || name.includes('/')) {
      return { operation: 'mcp', label: formatMcpToolName(name) ?? name };
    }
    const op = operationFromTitle(title);
    return op !== undefined ? { operation: op } : undefined;
  },
  formats: agyToolFormats,
  describeInput(input, classified) {
    const rec = isRecord(input) ? input : undefined;
    if (!rec) return {};
    const base: Partial<ToolActivityInput> = {};
    if (classified.operation === 'edit' || classified.operation === 'write') {
      const changes = toolFileChangesFromInput(rec, {
        allowWrite: classified.operation === 'write',
        formats: agyToolFormats,
      });
      if (changes.length > 0) base.changes = changes;
    }
    return base;
  },
};
