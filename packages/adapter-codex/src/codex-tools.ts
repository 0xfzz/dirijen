/**
 * Codex native tool names -> canonical tool activity.
 *
 * Codex's `apply_patch` payload is a vendor patch string (`*** Begin Patch`),
 * declared here as a `ToolPayloadFormat` rather than a shared-kit default.
 */
import {
  checklistFromItems,
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import type { ToolFileChange } from '@dirijen/protocol/adapter';
import { formatMcpToolName, isMcpToolName, type ToolOperation } from '@dirijen/protocol/adapter';

const BY_NAME: Readonly<Record<string, { operation: ToolOperation; label: string }>> = {
  shell: { operation: 'shell', label: 'Shell' },
  apply_patch: { operation: 'edit', label: 'Patch' },
  patch: { operation: 'edit', label: 'Patch' },
  web_search: { operation: 'web_search', label: 'Web search' },
  update_plan: { operation: 'plan', label: 'Plan' },
  collabAgentToolCall: { operation: 'agent', label: 'Agent' },
};

/** Parse Codex's `*** Begin Patch` format into canonical file changes. */
export function parseCodexApplyPatch(patchText: string): ToolFileChange[] {
  const changes: ToolFileChange[] = [];
  const lines = patchText.replace(/\r\n/g, '\n').split('\n');
  let current: { path: string; mode: ToolFileChange['change']; lines: string[] } | null = null;

  const flush = (): void => {
    if (!current?.path) return;
    const contentLines = current.lines;
    if (current.mode === 'create') {
      const content = contentLines
        .filter((line) => line.startsWith('+'))
        .map((line) => line.slice(1))
        .join('\n');
      if (content === '') {
        changes.push({ path: current.path, change: 'create', addedLines: 0, removedLines: 0 });
        return;
      }
      const parts = content.split(/\r?\n/);
      const unified = `@@ -0,0 +1,${parts.length} @@\n${parts.map((line) => `+${line}`).join('\n')}`;
      changes.push({
        path: current.path,
        change: 'create',
        unified,
        addedLines: parts.length,
        removedLines: 0,
      });
      return;
    }
    if (current.mode === 'delete') {
      changes.push({ path: current.path, change: 'delete' });
      return;
    }
    const body = contentLines.join('\n');
    changes.push({
      path: current.path,
      change: 'edit',
      ...(body.trim() !== '' ? { unified: body } : {}),
      addedLines: contentLines.filter((line) => line.startsWith('+')).length,
      removedLines: contentLines.filter((line) => line.startsWith('-')).length,
    });
  };

  for (const line of lines) {
    if (line.startsWith('*** Update File: ')) {
      flush();
      current = { path: line.slice(17).trim(), mode: 'edit', lines: [] };
    } else if (line.startsWith('*** Add File: ')) {
      flush();
      current = { path: line.slice(14).trim(), mode: 'create', lines: [] };
    } else if (line.startsWith('*** Delete File: ')) {
      flush();
      current = { path: line.slice(17).trim(), mode: 'delete', lines: [] };
    } else if (line.startsWith('*** Begin Patch') || line.startsWith('*** End Patch')) {
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return changes;
}

function looksLikeCodexApplyPatch(text: string): boolean {
  return text.includes('*** Begin Patch') || text.includes('*** Update File: ');
}

const CODEX_SUBJECT_KEYS: Partial<ToolSubjectKeyAliases> = {
  path: ['path', 'file_path', 'filePath', 'file'],
  command: ['command', 'cmd'],
  query: ['query', 'pattern'],
  searchPath: ['path', 'file_path', 'filePath'],
  glob: ['glob'],
  url: ['url', 'uri'],
  question: ['question'],
  questions: ['questions'],
};

export const codexToolFormat: ToolPayloadFormat = {
  name: 'codex',
  keys: {
    path: ['path', 'file_path', 'filePath', 'file'],
    oldText: ['old_string', 'oldText', 'old_str', 'old_content', 'oldContent', 'before'],
    newText: ['new_string', 'newText', 'new_str', 'new_content', 'newContent', 'after'],
    writeContent: ['content', 'new_source'],
    diffText: ['diff', 'unified', 'patch', 'patchText'],
  },
  subjectKeys: CODEX_SUBJECT_KEYS,
  parsePatchText(text) {
    if (!looksLikeCodexApplyPatch(text)) return [];
    return parseCodexApplyPatch(text);
  },
};

export const codexToolFormats: readonly ToolPayloadFormat[] = [codexToolFormat];

const CODEX_SLASH_MCP = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

export const codexTools: ToolNormalizerSpec = {
  classify({ name, kind }) {
    if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
    if (
      isMcpToolName(name) ||
      ((kind === undefined || kind === 'other') && CODEX_SLASH_MCP.test(name.trim()))
    ) {
      return { operation: 'mcp', label: formatMcpToolName(name) ?? name };
    }
    return undefined;
  },
  formats: codexToolFormats,
  describeInput(input, classified) {
    if (typeof input === 'string') {
      const changes = toolFileChangesFromInput(input, {
        allowWrite: true,
        formats: codexToolFormats,
      });
      return changes.length > 0 ? { changes } : {};
    }
    const rec = isRecord(input) ? input : undefined;
    if (!rec) return {};
    if (classified.operation === 'edit' || classified.operation === 'write') {
      const changes = toolFileChangesFromInput(rec, {
        allowWrite: true,
        formats: codexToolFormats,
      });
      if (changes.length > 0) return { changes };
    }
    if (classified.operation === 'shell') {
      const raw = rec['command'];
      const command = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.join(' ') : undefined;
      if (command !== undefined && command !== '') return { subject: { type: 'command', command } };
    }
    if (classified.operation === 'plan') {
      return checklistFromItems(rec['plan'] ?? rec['steps'] ?? rec['todos'], 'Plan');
    }
    if (classified.operation === 'web_search' || classified.operation === 'search') {
      return typeof rec['query'] === 'string' ? { subject: { type: 'search', query: rec['query'] } } : {};
    }
    return {};
  },
};
