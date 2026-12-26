/**
 * Claude Code native tool mapping onto the canonical `ToolActivity` vocabulary.
 * Runs once at the adapter boundary for both live exec events and the offline
 * transcript parser (which shares only the pure classifier above).
 */
import {
  checklistFromItems,
  extractToolContent,
  isRecord,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
} from '@dirijen/harness-kit';
import type { ToolActivityInput } from '@dirijen/protocol/adapter';
import { classifyClaudeTool, claudePathFromInput } from './claude-tools-pure.ts';

function stringField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

const CLAUDE_SUBJECT_KEYS: Partial<ToolSubjectKeyAliases> = {
  path: ['file_path', 'notebook_path', 'path'],
  command: ['command'],
  query: ['pattern', 'query'],
  searchPath: ['path'],
  glob: ['glob'],
  url: ['url', 'uri'],
  agentId: ['subagent_type'],
  agentTitle: ['description', 'prompt', 'title'],
  question: ['question'],
  questions: ['questions'],
  listPath: ['path'],
};

export const claudeToolFormat: ToolPayloadFormat = {
  name: 'claude',
  keys: {
    path: ['file_path', 'notebook_path', 'path'],
    oldText: ['old_string', 'oldText', 'old_str', 'old_content', 'oldContent', 'before'],
    newText: ['new_string', 'newText', 'new_str', 'new_content', 'newContent', 'after'],
    writeContent: ['content', 'new_source'],
    diffText: ['diff', 'unified', 'patch'],
  },
  subjectKeys: CLAUDE_SUBJECT_KEYS,
};

export const claudeToolFormats: readonly ToolPayloadFormat[] = [claudeToolFormat];

export const claudeTools: ToolNormalizerSpec = {
  classify: ({ name }) => classifyClaudeTool(name),
  formats: claudeToolFormats,

  describeInput(input, classified): Partial<ToolActivityInput> {
    const rec = isRecord(input) ? input : undefined;
    if (!rec) return {};
    const path = claudePathFromInput(rec);
    if (classified.operation === 'shell') {
      const command = stringField(rec, ['command']);
      if (command === undefined) return {};
      const cwd = stringField(rec, ['cwd']);
      return {
        subject: {
          type: 'command',
          command,
          ...(cwd !== undefined ? { cwd } : {}),
        },
      };
    }
    if (classified.operation === 'search') {
      const query = stringField(rec, ['pattern', 'query']) ?? '';
      const searchPath = stringField(rec, ['path']);
      const glob = stringField(rec, ['glob']);
      return {
        ...(query !== ''
          ? {
              subject: {
                type: 'search',
                query,
                ...(searchPath !== undefined ? { path: searchPath } : {}),
                ...(glob !== undefined ? { glob } : {}),
              },
            }
          : {}),
      };
    }
    if (classified.operation === 'fetch') {
      const url = stringField(rec, ['url']);
      return url !== undefined ? { subject: { type: 'url', url } } : {};
    }
    if (classified.operation === 'agent') {
      const title = stringField(rec, ['description', 'prompt']);
      const agentId = stringField(rec, ['subagent_type']);
      return title !== undefined || agentId !== undefined
        ? {
            subject: {
              type: 'agent',
              ...(agentId !== undefined ? { agentId } : {}),
              ...(title !== undefined ? { title } : {}),
            },
          }
        : {};
    }
    if (classified.nativeName === 'TodoWrite') {
      return checklistFromItems(rec['todos'], 'Todos');
    }
    if (classified.operation === 'question') {
      const questions = Array.isArray(rec['questions']) ? rec['questions'] : [];
      const first = questions.find(isRecord);
      const question =
        stringField(rec, ['question']) ?? (first ? stringField(first, ['question']) : undefined);
      return question !== undefined ? { subject: { type: 'question', question } } : {};
    }
    if (path !== undefined) {
      const lineValue = rec['offset'] ?? rec['line'];
      const line = typeof lineValue === 'number' && Number.isFinite(lineValue) ? lineValue : undefined;
      return {
        subject: { type: 'file', path, ...(line !== undefined ? { line } : {}) },
        ...(classified.operation === 'write'
          ? {
              changes: toolFileChangesFromInput(rec, {
                allowWrite: true,
                fallbackPath: path,
                formats: claudeToolFormats,
              }),
            }
          : classified.operation === 'edit'
            ? {
                changes: toolFileChangesFromInput(rec, {
                  fallbackPath: path,
                  formats: claudeToolFormats,
                }),
              }
            : {}),
      };
    }
    return {};
  },

  describeResult(result) {
    if (result === undefined) return {};
    const content = extractToolContent(result);
    return content.length > 0 ? { content } : {};
  },
};
