/**
 * Data-driven tool payload formats: field alias tables, patch syntaxes, and
 * structured input/result extraction hooks. Generic primitives live in
 * `changes-core.ts`; adapters can supply their own `ToolPayloadFormat` entries
 * on `ToolNormalizerSpec` while the default preset preserves legacy shapes.
 */
import type { ToolFileChange } from '@dirijen/protocol/adapter';
import { isRecord } from '../data/get.ts';
import {
  type editChange,
  type pickRawString,
  type pickString,
  splitUnifiedByFile,
  writeChange,
} from './changes-core.ts';
import { summarizeUnifiedDiff } from './diff-lines.ts';

export const PATH_KEYS = [
  'file_path',
  'filePath',
  'Path',
  'TargetFile',
  'targetFile',
  'target_file',
  'notebook_path',
  'path',
  'filepath',
  'AbsolutePath',
] as const;
export const OLD_TEXT_KEYS = [
  'old_string',
  'oldString',
  'oldText',
  'old_text',
  'old_str',
  'old_content',
  'oldContent',
  'Target',
  'target',
  'TargetContent',
  'targetContent',
  'original',
  'originalText',
  'search',
  'before',
] as const;
export const NEW_TEXT_KEYS = [
  'new_string',
  'newString',
  'newText',
  'new_text',
  'new_str',
  'new_content',
  'newContent',
  'Replacement',
  'replacement',
  'ReplacementContent',
  'replacementContent',
  'modified',
  'updatedText',
  'replace',
  'after',
  'new_source',
] as const;
export const WRITE_CONTENT_KEYS = [
  'CodeContent',
  'code_content',
  'content',
  'Content',
  'file_content',
  'fileContent',
  'newContent',
  'new_source',
  'source',
  'body',
] as const;
export const DIFF_TEXT_KEYS = ['diff', 'unified', 'patch', 'patchText'] as const;

export interface ToolFieldKeys {
  readonly path: readonly string[];
  readonly oldText: readonly string[];
  readonly newText: readonly string[];
  readonly writeContent: readonly string[];
  readonly diffText: readonly string[];
}

export interface ToolSubjectKeyAliases {
  readonly path: readonly string[];
  readonly command: readonly string[];
  readonly query: readonly string[];
  readonly searchPath: readonly string[];
  readonly glob: readonly string[];
  readonly url: readonly string[];
  readonly agentId: readonly string[];
  readonly agentTitle: readonly string[];
  readonly question: readonly string[];
  readonly questions: readonly string[];
  readonly listPath: readonly string[];
}

export interface ToolChangeContext {
  readonly keys: ToolFieldKeys;
  readonly allowWrite: boolean;
  readonly fallbackPath?: string | undefined;
  readonly editChange: typeof editChange;
  readonly writeChange: typeof writeChange;
  readonly pickString: typeof pickString;
  readonly pickRawString: typeof pickRawString;
  readonly changesFromPatchString: (text: string | undefined, fallbackPath?: string) => ToolFileChange[];
}

/**
 * Harness-owned payload handling: field aliases, patch parsers, and structured
 * shape hooks. Multiple formats compose in declaration order.
 */
export interface ToolPayloadFormat {
  readonly name?: string;
  readonly keys?: Partial<ToolFieldKeys>;
  readonly subjectKeys?: Partial<ToolSubjectKeyAliases>;
  /** Parse a patch string in this format's syntax; return [] when unrecognized. */
  readonly parsePatchText?: (text: string, fallbackPath?: string) => ToolFileChange[];
  /** Structured input extraction, tried before the generic key extraction. */
  readonly extractInput?: (input: unknown, ctx: ToolChangeContext) => ToolFileChange[];
  /** Structured result extraction, tried before the generic key extraction. */
  readonly extractResult?: (result: unknown, ctx: ToolChangeContext) => ToolFileChange[];
}

/** Minimal generic aliases used by core extraction before any adapter data. */
const BASE_TOOL_KEYS: ToolFieldKeys = {
  path: ['path', 'file_path', 'filePath'],
  oldText: ['old_string', 'oldText', 'old_content', 'oldContent', 'before'],
  newText: ['new_string', 'newText', 'new_content', 'newContent', 'after'],
  writeContent: ['content'],
  diffText: ['diff', 'unified', 'patch'],
};

const BASE_SUBJECT_KEYS: ToolSubjectKeyAliases = {
  path: ['path', 'file_path', 'filePath'],
  command: ['command', 'cmd'],
  query: ['query', 'pattern', 'q'],
  searchPath: ['path', 'directory'],
  glob: ['glob'],
  url: ['url', 'uri'],
  agentId: ['agentId'],
  agentTitle: ['title', 'prompt'],
  question: ['question'],
  questions: ['questions'],
  listPath: ['path', 'directory', 'dir'],
};

const DEFAULT_SUBJECT_KEYS: ToolSubjectKeyAliases = {
  path: PATH_KEYS,
  command: ['command', 'cmd', 'CommandLine', 'Command'],
  query: ['query', 'Query', 'pattern', 'Pattern', 'q'],
  searchPath: ['path', 'Path', 'SearchPath', 'directory'],
  glob: ['glob', 'Glob'],
  url: ['url', 'Url', 'uri', 'URL'],
  agentId: ['agentId', 'agent_id', 'subagent_type'],
  agentTitle: ['description', 'title', 'prompt'],
  question: ['question'],
  questions: ['questions'],
  listPath: [...PATH_KEYS, 'directory', 'dir'],
};

function parseApplyPatch(patchText: string): ToolFileChange[] {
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
      changes.push(writeChange(current.path, content));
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

function looksLikeApplyPatch(text: string): boolean {
  return text.includes('*** Begin Patch') || text.includes('*** Update File: ');
}

const DEFAULT_TOOL_FORMAT: ToolPayloadFormat = {
  name: 'builtin-default',
  keys: {
    path: PATH_KEYS,
    oldText: OLD_TEXT_KEYS,
    newText: NEW_TEXT_KEYS,
    writeContent: WRITE_CONTENT_KEYS,
    diffText: DIFF_TEXT_KEYS,
  },
  subjectKeys: DEFAULT_SUBJECT_KEYS,
  parsePatchText(text, fallbackPath) {
    if (looksLikeApplyPatch(text)) {
      const parsed = parseApplyPatch(text);
      if (parsed.length > 0) return parsed;
    }
    if (/^@@ /m.test(text) || /^diff --git /m.test(text) || /^--- .+\n\+\+\+ /.test(text)) {
      return splitUnifiedByFile(text, fallbackPath);
    }
    return [];
  },
  extractInput(input, ctx) {
    if (!isRecord(input) || Array.isArray(input['edits'])) return [];
    const chunks = Array.isArray(input['ReplacementChunks']) ? input['ReplacementChunks'] : undefined;
    if (!chunks) return [];
    const path = ctx.pickString(input, ctx.keys.path) ?? ctx.fallbackPath;
    const changes: ToolFileChange[] = [];
    for (const chunk of chunks) {
      if (!isRecord(chunk)) continue;
      const chunkPath = ctx.pickString(chunk, ctx.keys.path) ?? path ?? 'file';
      const oldText = ctx.pickRawString(chunk, ctx.keys.oldText);
      const newText = ctx.pickRawString(chunk, ctx.keys.newText);
      if (oldText !== undefined || newText !== undefined) {
        changes.push(ctx.editChange(chunkPath, oldText, newText));
      }
    }
    return changes;
  },
  extractResult(result, ctx) {
    if (!isRecord(result)) return [];
    const metadata = isRecord(result['metadata']) ? result['metadata'] : undefined;
    const filediff = isRecord(metadata?.['filediff'])
      ? metadata['filediff']
      : isRecord(result['filediff'])
        ? result['filediff']
        : undefined;
    if (filediff) {
      const path = ctx.pickString(filediff, ['file', ...ctx.keys.path]) ?? ctx.fallbackPath ?? 'file';
      const before = ctx.pickRawString(filediff, ['before', ...ctx.keys.oldText]);
      const after = ctx.pickRawString(filediff, ['after', ...ctx.keys.newText]);
      if (before !== undefined && after !== undefined) {
        return [ctx.editChange(path, before, after)];
      }
    }
    if (result['type'] === 'diff') return [];
    if (Array.isArray(result['structuredPatch']) && result['structuredPatch'].length > 0) {
      const path = ctx.pickString(result, ctx.keys.path) ?? ctx.fallbackPath;
      const rawLines: string[] = [];
      for (const hunk of result['structuredPatch']) {
        if (!isRecord(hunk) || !Array.isArray(hunk['lines'])) continue;
        const oldStart = typeof hunk['oldStart'] === 'number' ? hunk['oldStart'] : 1;
        const oldLines = typeof hunk['oldLines'] === 'number' ? hunk['oldLines'] : 1;
        const newStart = typeof hunk['newStart'] === 'number' ? hunk['newStart'] : 1;
        const newLines = typeof hunk['newLines'] === 'number' ? hunk['newLines'] : 1;
        rawLines.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
        for (const line of hunk['lines']) {
          if (typeof line === 'string') rawLines.push(line);
        }
      }
      if (rawLines.length > 0) {
        const unified = rawLines.join('\n');
        return [
          {
            path: path ?? 'file',
            change: 'edit',
            unified,
            ...summarizeUnifiedDiff(unified),
          },
        ];
      }
    }
    return [];
  },
};

export const DEFAULT_TOOL_FORMATS: readonly ToolPayloadFormat[] = [DEFAULT_TOOL_FORMAT];

function mergeKeys(base: ToolFieldKeys, extra: Partial<ToolFieldKeys> | undefined): ToolFieldKeys {
  if (!extra) return base;
  return {
    path: extra.path ?? base.path,
    oldText: extra.oldText ?? base.oldText,
    newText: extra.newText ?? base.newText,
    writeContent: extra.writeContent ?? base.writeContent,
    diffText: extra.diffText ?? base.diffText,
  };
}

function mergeSubjectKeys(
  base: ToolSubjectKeyAliases,
  extra: Partial<ToolSubjectKeyAliases> | undefined,
): ToolSubjectKeyAliases {
  if (!extra) return base;
  return {
    path: extra.path ?? base.path,
    command: extra.command ?? base.command,
    query: extra.query ?? base.query,
    searchPath: extra.searchPath ?? base.searchPath,
    glob: extra.glob ?? base.glob,
    url: extra.url ?? base.url,
    agentId: extra.agentId ?? base.agentId,
    agentTitle: extra.agentTitle ?? base.agentTitle,
    question: extra.question ?? base.question,
    questions: extra.questions ?? base.questions,
    listPath: extra.listPath ?? base.listPath,
  };
}

/** Resolve the field alias tables used for generic payload extraction. */
export function resolveToolKeys(formats?: readonly ToolPayloadFormat[]): ToolFieldKeys {
  if (formats === undefined) return mergeKeys(BASE_TOOL_KEYS, DEFAULT_TOOL_FORMAT.keys);
  return formats.reduce((acc, format) => mergeKeys(acc, format.keys), BASE_TOOL_KEYS);
}

/** Resolve subject-field aliases from format specs plus an optional override. */
export function resolveSubjectKeys(
  formats?: readonly ToolPayloadFormat[],
  overrides?: Partial<ToolSubjectKeyAliases>,
): ToolSubjectKeyAliases {
  let keys =
    formats === undefined
      ? DEFAULT_SUBJECT_KEYS
      : formats.reduce((acc, format) => mergeSubjectKeys(acc, format.subjectKeys), BASE_SUBJECT_KEYS);
  if (overrides !== undefined) keys = mergeSubjectKeys(keys, overrides);
  return keys;
}
