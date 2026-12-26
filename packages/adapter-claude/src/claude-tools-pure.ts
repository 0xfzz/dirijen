/**
 * Pure Claude tool-name classification shared by the live exec spec and the
 * offline native-transcript parser (which the formal model imports, so this
 * module only imports the zero-dependency protocol contract).
 */
import { formatMcpToolName, isMcpToolName, type ToolOperation } from '@dirijen/protocol/adapter';

interface Classification {
  readonly operation: ToolOperation;
  readonly label?: string;
}

const BY_NAME: Readonly<Record<string, Classification>> = {
  Bash: { operation: 'shell', label: 'Shell' },
  BashOutput: { operation: 'shell', label: 'Shell output' },
  Read: { operation: 'read', label: 'Read' },
  Edit: { operation: 'edit', label: 'Edit' },
  MultiEdit: { operation: 'edit', label: 'Edit' },
  Write: { operation: 'write', label: 'Write' },
  NotebookEdit: { operation: 'edit', label: 'Notebook' },
  Grep: { operation: 'search', label: 'Search' },
  Glob: { operation: 'search', label: 'Find' },
  LS: { operation: 'list', label: 'List' },
  WebFetch: { operation: 'fetch', label: 'Fetch' },
  WebSearch: { operation: 'web_search', label: 'Web search' },
  Task: { operation: 'agent', label: 'Agent' },
  Agent: { operation: 'agent', label: 'Agent' },
  TodoWrite: { operation: 'plan', label: 'Plan' },
  ToolSearch: { operation: 'plan', label: 'Tool search' },
  AskUserQuestion: { operation: 'question', label: 'Question' },
};

export function classifyClaudeTool(name: string): Classification | undefined {
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
  const slashMcp = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(name.trim());
  if (isMcpToolName(name) || slashMcp) {
    return { operation: 'mcp', label: formatMcpToolName(name) ?? name };
  }
  return undefined;
}

export function claudePathFromInput(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  for (const key of ['file_path', 'notebook_path', 'path']) {
    const value = input[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}
