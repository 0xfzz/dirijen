/**
 * Command Code native tool names -> canonical tool activity.
 */

import type { ToolClassifyInput } from '@dirijen/harness-kit';
import {
  checklistFromItems,
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import { formatMcpToolName, isMcpToolName, type ToolOperation } from '@dirijen/protocol/adapter';

const BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  agent: { operation: 'agent', label: 'Agent' },
  Agent: { operation: 'agent', label: 'Agent' },
  agent_output: { operation: 'agent', label: 'Subagent output' },
  agent_wait: { operation: 'agent', label: 'Agent wait' },
  run_command: { operation: 'shell', label: 'Shell' },
  read_file: { operation: 'read', label: 'Read' },
  write_file: { operation: 'write', label: 'Write' },
  edit_file: { operation: 'edit', label: 'Edit' },
  grep_search: { operation: 'search', label: 'Search' },
  list_dir: { operation: 'list', label: 'List' },
  shell_output: { operation: 'shell', label: 'Shell output' },
  shell_tasks: { operation: 'shell', label: 'Shell tasks' },
  kill_shell: { operation: 'shell', label: 'Stop shell' },
  monitor_events: { operation: 'shell', label: 'Monitor' },
  todo_write: { operation: 'plan', label: 'Plan' },
  todowrite: { operation: 'plan', label: 'Plan' },
  tool_search: { operation: 'plan', label: 'Tool search' },
  toolsearch: { operation: 'plan', label: 'Tool search' },
  update_plan: { operation: 'plan', label: 'Plan' },
};

const TITLE_BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  'Shell: ': { operation: 'shell', label: 'Shell' },
  'Monitor: ': { operation: 'shell', label: 'Monitor' },
  'Kill: ': { operation: 'shell', label: 'Stop shell' },
  'Agent wait': { operation: 'agent', label: 'Agent wait' },
  'Wait for subagent': { operation: 'agent', label: 'Agent wait' },
  'Check subagent': { operation: 'agent', label: 'Subagent status' },
  'Read ': { operation: 'read', label: 'Read' },
  'Edit ': { operation: 'edit', label: 'Edit' },
  'Write ': { operation: 'write', label: 'Write' },
  'Delete ': { operation: 'delete', label: 'Delete' },
  'Move ': { operation: 'move', label: 'Move' },
};

const COMMAND_CODE_SLASH_MCP = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

function classifyTitle(title: string | undefined): { operation: ToolOperation; label: string } | undefined {
  if (title === undefined) return undefined;
  for (const [prefix, value] of Object.entries(TITLE_BY_NAME)) {
    if (title === prefix || title.startsWith(prefix)) return value;
  }
  return undefined;
}

function lookupName(input: ToolClassifyInput): { operation: ToolOperation; label: string } | undefined {
  if (Object.hasOwn(BY_NAME, input.name)) return BY_NAME[input.name];
  const fromTitle = classifyTitle(input.name);
  if (fromTitle) return fromTitle;
  return classifyTitle(input.title);
}

/**
 * Command Code tool payload aliases. Its file tools use snake_case
 * `file_path`/`old_string`/`new_string`/`content` and shell/agent fields use
 * `command`/`description`/`agent_id`; keep the adapter's own table instead of
 * relying on the generic harness defaults.
 */
export const commandCodeToolFormats: readonly ToolPayloadFormat[] = [
  {
    name: 'commandcode',
    keys: {
      path: ['file_path', 'path', 'filePath', 'target_file'],
      oldText: ['old_string', 'oldText', 'old_str', 'old_text', 'oldString', 'before'],
      newText: ['new_string', 'newText', 'new_str', 'new_text', 'newString', 'after'],
      writeContent: ['content', 'file_content', 'fileContent', 'body'],
      diffText: ['patch', 'diff', 'unified', 'patchText'],
    },
    subjectKeys: {
      path: ['file_path', 'path', 'filePath'],
      command: ['command', 'cmd'],
      query: ['pattern', 'query'],
      searchPath: ['path', 'file_path', 'directory'],
      glob: ['glob'],
      url: ['url'],
      agentId: ['agent_id', 'agentId', 'subagent_type'],
      agentTitle: ['description', 'prompt', 'title'],
      question: ['question'],
      questions: ['questions'],
      listPath: ['path', 'file_path', 'directory', 'dir'],
    },
  },
];

export const commandCodeTools: ToolNormalizerSpec = {
  formats: commandCodeToolFormats,
  classify(input) {
    const known = lookupName(input);
    if (known) return known;
    if (
      isMcpToolName(input.name) ||
      ((input.kind === undefined || input.kind === 'other') && COMMAND_CODE_SLASH_MCP.test(input.name.trim()))
    ) {
      return { operation: 'mcp', label: formatMcpToolName(input.name) ?? input.name.trim() };
    }
    if (input.kind === undefined) {
      const title = input.title ?? input.name;
      if (title.startsWith('Shell: ')) return { operation: 'shell', label: 'Shell' };
    }
    return undefined;
  },
  describeInput(input, classified) {
    const rec = isRecord(input) ? input : undefined;
    if (rec && classified.operation === 'plan') {
      return checklistFromItems(rec['todos'] ?? rec['steps'] ?? rec['plan'], 'Plan');
    }
    if (rec && (classified.operation === 'edit' || classified.operation === 'write')) {
      const changes = toolFileChangesFromInput(rec, {
        allowWrite: classified.operation === 'write',
        formats: commandCodeToolFormats,
      });
      if (changes.length > 0) return { changes };
    }
    return {};
  },
};
