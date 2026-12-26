/**
 * Antigravity (`agy`) native tool names -> canonical tool activity. ACP already
 * carries `kind` for most calls; this table covers its own tool labels.
 */
import {
  checklistFromItems,
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import type { ToolActivityInput, ToolFact, ToolOperation, ToolSubject } from '@dirijen/protocol/adapter';
import { formatMcpToolName, isMcpToolName } from '@dirijen/protocol/adapter';

const BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  read_file: { operation: 'read', label: 'Read' },
  view_file: { operation: 'read', label: 'Read' },
  view_file_outline: { operation: 'read', label: 'Outline' },
  view_code_item: { operation: 'read', label: 'Symbol' },
  todo_write: { operation: 'plan', label: 'Plan' },
  todowrite: { operation: 'plan', label: 'Plan' },
  tool_search: { operation: 'plan', label: 'Tool search' },
  toolsearch: { operation: 'plan', label: 'Tool search' },
  update_plan: { operation: 'plan', label: 'Plan' },
  update_steps: { operation: 'plan', label: 'Steps' },
  write_file: { operation: 'write', label: 'Write' },
  write_to_file: { operation: 'write', label: 'Write' },
  edit_file: { operation: 'edit', label: 'Edit' },
  replace_file_content: { operation: 'edit', label: 'Edit' },
  multi_replace_file_content: { operation: 'edit', label: 'Edit' },
  run_command: { operation: 'shell', label: 'Shell' },
  manage_task: { operation: 'shell', label: 'Task' },
  schedule: { operation: 'shell', label: 'Schedule' },
  command_status: { operation: 'shell', label: 'Command status' },
  send_command_input: { operation: 'shell', label: 'Command input' },
  grep_search: { operation: 'search', label: 'Search' },
  find_by_name: { operation: 'search', label: 'Find' },
  list_dir: { operation: 'list', label: 'List' },
  ask_question: { operation: 'question', label: 'Question' },
  read_url_content: { operation: 'fetch', label: 'Fetch' },
  search_web: { operation: 'web_search', label: 'Web search' },
  list_resources: { operation: 'mcp', label: 'MCP resources' },
  read_resource: { operation: 'mcp', label: 'MCP resource' },
  invoke_subagent: { operation: 'agent', label: 'Subagent' },
  define_subagent: { operation: 'agent', label: 'Define agent' },
  manage_subagents: { operation: 'agent', label: 'Manage agents' },
  send_message: { operation: 'agent', label: 'Message agent' },
  run_workflow: { operation: 'agent', label: 'Workflow' },
  swarm: { operation: 'agent', label: 'Swarm' },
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
  command: ['CommandLine', 'command', 'Command', 'cmd'],
  query: ['Query', 'query', 'Pattern', 'pattern'],
  searchPath: ['SearchPath', 'SearchDirectory', 'DirectoryPath', 'Path', 'path', 'directory'],
  glob: ['Glob', 'glob'],
  url: ['Url', 'url', 'URL', 'uri', 'Uri'],
  agentId: ['agentId', 'agent_id', 'subagent_type', 'TypeName', 'Recipient'],
  agentTitle: ['Role', 'Description', 'description', 'title', 'Prompt', 'prompt'],
  question: ['question', 'Question'],
  questions: ['questions', 'Questions'],
  listPath: ['Path', 'DirectoryPath', 'path', 'directory', 'dir'],
};

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function summarizeMcpArguments(args: unknown): ToolSubject | undefined {
  if (!isRecord(args)) {
    const text = nonEmptyString(args);
    return text !== undefined ? { type: 'text', text } : undefined;
  }
  const query = nonEmptyString(args['query'] ?? args['Query'] ?? args['q'] ?? args['pattern']);
  if (query !== undefined) return { type: 'search', query };
  const path = nonEmptyString(args['path'] ?? args['file_path'] ?? args['filePath'] ?? args['Path']);
  if (path !== undefined) return { type: 'file', path };
  const url = nonEmptyString(args['url'] ?? args['Url'] ?? args['uri'] ?? args['Uri']);
  if (url !== undefined) return { type: 'url', url };
  const primary = nonEmptyString(
    args['sessionId'] ?? args['ref'] ?? args['id'] ?? args['title'] ?? args['name'],
  );
  if (primary !== undefined) {
    const extras: string[] = [];
    const view = nonEmptyString(args['view']);
    if (view !== undefined) extras.push(view);
    const lines = nonEmptyString(args['lines']);
    if (lines !== undefined) extras.push(lines);
    return { type: 'text', text: extras.length > 0 ? `${primary} (${extras.join(', ')})` : primary };
  }
  return undefined;
}

function describeCallMcpTool(
  rec: Record<string, unknown>,
  title: string | undefined,
): Partial<ToolActivityInput> {
  const server = nonEmptyString(rec['ServerName'] ?? rec['serverName'] ?? rec['server']);
  const tool = nonEmptyString(rec['ToolName'] ?? rec['toolName'] ?? rec['tool']);
  const rawArgs = rec['Arguments'] ?? rec['arguments'] ?? rec['args'];
  const fromTitle = title?.replace(/^MCP\s+Tool\s+/i, '').trim();
  const label =
    server !== undefined && tool !== undefined
      ? `${server} / ${tool}`
      : (tool ?? (fromTitle !== undefined && fromTitle !== '' ? fromTitle : undefined));
  const facts: ToolFact[] = [];
  if (server !== undefined) facts.push({ label: 'Server', value: server, mono: true });
  if (tool !== undefined) facts.push({ label: 'Tool', value: tool, mono: true });
  const subject = summarizeMcpArguments(rawArgs);
  return {
    operation: 'mcp',
    ...(label !== undefined ? { label } : {}),
    ...(subject !== undefined ? { subject } : {}),
    ...(rawArgs !== undefined ? { input: rawArgs } : {}),
    ...(facts.length > 0 ? { facts } : {}),
  };
}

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

const AGY_SLASH_MCP = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

export const agyTools: ToolNormalizerSpec = {
  classify({ name, title, kind }) {
    if (name === 'call_mcp_tool') return { operation: 'mcp' };
    if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
    if (
      isMcpToolName(name) ||
      ((kind === undefined || kind === 'other') && AGY_SLASH_MCP.test(name.trim()))
    ) {
      return { operation: 'mcp', label: formatMcpToolName(name) ?? name };
    }
    const op = operationFromTitle(title);
    return op !== undefined ? { operation: op } : undefined;
  },
  formats: agyToolFormats,
  describeInput(input, classified) {
    const rec = isRecord(input) ? input : undefined;
    if (!rec) return {};
    if (classified.nativeName === 'call_mcp_tool') {
      return describeCallMcpTool(rec, classified.title);
    }
    if (classified.nativeName === 'read_file' || classified.nativeName === 'view_file') {
      const path = nonEmptyString(rec['Path'] ?? rec['AbsolutePath'] ?? rec['path']);
      const start = typeof rec['StartLine'] === 'number' ? rec['StartLine'] : undefined;
      const end = typeof rec['EndLine'] === 'number' ? rec['EndLine'] : undefined;
      if (path !== undefined) {
        return {
          subject: {
            type: 'file',
            path,
            ...(start !== undefined ? { line: start } : {}),
            ...(end !== undefined ? { endLine: end } : {}),
          },
        };
      }
    }
    if (classified.nativeName === 'run_command') {
      const summary = nonEmptyString(rec['toolSummary']);
      const command = nonEmptyString(rec['CommandLine'] ?? rec['command'] ?? rec['cmd']);
      return {
        ...(command !== undefined ? { subject: { type: 'command', command } } : {}),
        ...(summary !== undefined ? { facts: [{ label: 'Summary', value: summary, mono: false }] } : {}),
      };
    }
    if (classified.nativeName === 'manage_task') {
      const action = nonEmptyString(rec['Action']);
      const taskId = nonEmptyString(rec['TaskId']);
      const text = [action, taskId].filter(Boolean).join(' ');
      return text !== '' ? { subject: { type: 'text', text } } : {};
    }
    if (classified.nativeName === 'schedule') {
      const prompt = nonEmptyString(rec['Prompt']);
      const expr = nonEmptyString(rec['CronExpression']);
      return prompt !== undefined
        ? {
            subject: { type: 'text', text: prompt },
            ...(expr !== undefined ? { facts: [{ label: 'Cron', value: expr, mono: true }] } : {}),
          }
        : {};
    }
    if (classified.nativeName === 'update_steps') {
      return checklistFromItems(rec['steps'], 'Steps');
    }
    if (
      classified.nativeName === 'todo_write' ||
      classified.nativeName === 'todowrite' ||
      classified.nativeName === 'update_plan'
    ) {
      return checklistFromItems(rec['todos'] ?? rec['steps'] ?? rec['plan'], 'Plan');
    }
    if (classified.nativeName === 'list_resources' || classified.nativeName === 'read_resource') {
      const server = nonEmptyString(rec['ServerName']);
      const uri = nonEmptyString(rec['Uri']);
      return {
        ...(uri !== undefined
          ? { subject: { type: 'url', url: uri } }
          : server !== undefined
            ? { subject: { type: 'text', text: server } }
            : {}),
        ...(server !== undefined ? { facts: [{ label: 'Server', value: server, mono: true }] } : {}),
      };
    }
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
