/**
 * OpenCode native tool names -> canonical tool activity.
 */
import {
  checklistFromItems,
  codeBlockFromInput,
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import type { ToolFileChange, ToolOperation } from '@dirijen/protocol/adapter';
import { formatMcpToolName, isMcpToolName } from '@dirijen/protocol/adapter';

const BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  read: { operation: 'read', label: 'Read' },
  write: { operation: 'write', label: 'Write' },
  edit: { operation: 'edit', label: 'Edit' },
  patch: { operation: 'edit', label: 'Patch' },
  apply_patch: { operation: 'edit', label: 'Patch' },
  multiedit: { operation: 'edit', label: 'Edit' },
  bash: { operation: 'shell', label: 'Shell' },
  shell: { operation: 'shell', label: 'Shell' },
  grep: { operation: 'search', label: 'Search' },
  glob: { operation: 'search', label: 'Find' },
  ls: { operation: 'list', label: 'List' },
  list: { operation: 'list', label: 'List' },
  webfetch: { operation: 'fetch', label: 'Fetch' },
  websearch: { operation: 'web_search', label: 'Web search' },
  task: { operation: 'agent', label: 'Agent' },
  todowrite: { operation: 'plan', label: 'Plan' },
  question: { operation: 'question', label: 'Question' },
};

const normalizeName = (name: string): string => name.toLowerCase();
const OPENCODE_SLASH_MCP = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

const OPENCODE_SUBJECT_KEYS: Partial<ToolSubjectKeyAliases> = {
  path: ['filePath', 'file_path', 'path'],
  command: ['command', 'cmd'],
  query: ['pattern', 'query'],
  searchPath: ['path', 'filePath', 'file_path'],
  glob: ['glob'],
  url: ['url', 'uri'],
  agentId: ['subagent_type', 'agentId'],
  agentTitle: ['description', 'title', 'prompt'],
  question: ['question'],
  questions: ['questions'],
  listPath: ['filePath', 'file_path', 'path', 'directory', 'dir'],
};

export const opencodeToolFormat: ToolPayloadFormat = {
  name: 'opencode',
  keys: {
    path: ['filePath', 'file_path', 'path'],
    oldText: ['oldString', 'old_string', 'oldText', 'old_content', 'oldContent', 'before'],
    newText: ['newString', 'new_string', 'newText', 'new_content', 'newContent', 'after'],
    writeContent: ['content', 'newContent', 'new_source'],
    diffText: ['diff', 'unified', 'patch'],
  },
  subjectKeys: OPENCODE_SUBJECT_KEYS,
  extractResult(result, ctx) {
    if (!isRecord(result)) return [];
    const metadata = isRecord(result['metadata']) ? result['metadata'] : undefined;
    const filediff = isRecord(metadata?.['filediff'])
      ? metadata['filediff']
      : isRecord(result['filediff'])
        ? result['filediff']
        : undefined;
    if (!filediff) return [];
    const path = ctx.pickString(filediff, ['file', ...ctx.keys.path]) ?? ctx.fallbackPath ?? 'file';
    const before = ctx.pickRawString(filediff, ['before', ...ctx.keys.oldText]);
    const after = ctx.pickRawString(filediff, ['after', ...ctx.keys.newText]);
    if (before === undefined || after === undefined) return [];
    return [ctx.editChange(path, before, after)] satisfies ToolFileChange[];
  },
};

export const opencodeToolFormats: readonly ToolPayloadFormat[] = [opencodeToolFormat];

export const opencodeTools: ToolNormalizerSpec = {
  classify({ name, kind }) {
    const lower = normalizeName(name);
    if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower];
    if (
      isMcpToolName(name) ||
      ((kind === undefined || kind === 'other') && OPENCODE_SLASH_MCP.test(name.trim()))
    ) {
      return { operation: 'mcp', label: formatMcpToolName(name) ?? name };
    }
    return undefined;
  },
  formats: opencodeToolFormats,
  describeInput(input, classified) {
    const rec = isRecord(input) ? input : undefined;
    if (rec && classified.operation === 'plan') {
      return checklistFromItems(rec['todos'] ?? rec['steps'] ?? rec['plan'], 'Plan');
    }
    if (rec && classified.nativeName.toLowerCase() === 'execute') {
      return codeBlockFromInput(rec, 'code', 'Code', 'typescript');
    }
    if (rec && (classified.operation === 'edit' || classified.operation === 'write')) {
      const changes = toolFileChangesFromInput(rec, {
        allowWrite: classified.operation === 'write',
        formats: opencodeToolFormats,
      });
      if (changes.length > 0) return { changes };
    }
    return {};
  },
};
