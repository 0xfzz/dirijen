/**
 * @deprecated Legacy vendor payload change extractors for logs/blocks without
 * canonical `ToolActivity.changes`; kept for old transcripts and plugin
 * `changeExtractor` compatibility.
 */
import { listRegisteredChangeExtractors, type PluginChangeExtractor } from '@dirijen/web-sdk/client';
import {
  EDIT_TOOL_NAMES,
  NON_FILE_CHANGE_KINDS,
  NON_FILE_CHANGE_TOOL_NAMES,
  normalizeToolName,
} from '../tool-catalog.ts';
import {
  computeLineDiff,
  findDiffStringInPayload,
  looksLikeApplyPatch,
  looksLikeUnifiedDiff,
  makeEditEntry,
  makeWriteEntry,
  parseApplyPatch,
  parseUnifiedDiff,
  splitMultiFileUnifiedDiff,
} from './diff-lines.ts';
import {
  asRecord,
  DIFF_TEXT_KEYS,
  NEW_TEXT_KEYS,
  OLD_TEXT_KEYS,
  PATH_KEYS,
  pickRawString,
  pickString,
  WRITE_CONTENT_KEYS,
} from './partial-json.ts';
import type {
  ChangeExtractor,
  DiffLine,
  FileChangeEntry,
  NormalizedToolCallContext,
  ToolCallBlock,
} from './types.ts';

export { EDIT_TOOL_NAMES, normalizeToolName };

export function cleanPathFromTitle(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const trimmed = title.trim();
  const withoutVerb = trimmed.replace(/^(?:file|edit|write|create|update|patch)\s+/i, '').trim();
  const candidate = withoutVerb !== '' ? withoutVerb : trimmed;
  return candidate.includes('/') || candidate.includes('.') ? candidate : undefined;
}

export function isExplicitlyNonFileTool(block: ToolCallBlock): boolean {
  if (block.kind !== undefined && NON_FILE_CHANGE_KINDS.has(block.kind)) return true;
  return NON_FILE_CHANGE_TOOL_NAMES.has(normalizeToolName(block));
}

export function isEditOrWriteTool(block: ToolCallBlock): boolean {
  if (isExplicitlyNonFileTool(block)) return false;
  if (block.kind === 'edit') return true;
  const toolName = normalizeToolName(block);
  if (EDIT_TOOL_NAMES.has(toolName)) return true;
  const rec = asRecord(block.input, 0, false);
  if (!rec) return false;
  return (
    (pickRawString(rec, OLD_TEXT_KEYS) !== undefined && pickRawString(rec, NEW_TEXT_KEYS) !== undefined) ||
    Array.isArray(rec['edits']) ||
    Array.isArray(rec['ReplacementChunks'])
  );
}

/** Built-in ordered extractor plugins for structured diff payload shapes. */
export const defaultChangeExtractors: readonly ChangeExtractor[] = [
  {
    id: 'acp-structured-diff',
    extract: ({ block, resultRec, fallbackPath }) => {
      const resultList = Array.isArray(block.result)
        ? block.result
        : Array.isArray(resultRec?.['content'])
          ? (resultRec['content'] as unknown[])
          : undefined;
      if (!resultList) return [];

      const entries: FileChangeEntry[] = [];
      for (const item of resultList) {
        const rec = asRecord(item);
        if (rec?.['type'] !== 'diff') continue;
        const itemPath = pickString(rec, PATH_KEYS) ?? fallbackPath ?? 'file';
        const unified = pickString(rec, DIFF_TEXT_KEYS);
        if (unified) {
          entries.push(...splitMultiFileUnifiedDiff(unified, itemPath));
          continue;
        }
        const oldText = pickRawString(rec, OLD_TEXT_KEYS);
        const newText = pickRawString(rec, NEW_TEXT_KEYS);
        if (oldText !== undefined || newText !== undefined) {
          entries.push(makeEditEntry(itemPath, computeLineDiff(oldText ?? '', newText ?? '')));
        }
      }
      return entries;
    },
  },
  {
    id: 'multi-chunk-edit',
    extract: ({ inputRec, fallbackPath }) => {
      if (!inputRec) return [];
      const chunks = Array.isArray(inputRec['edits'])
        ? inputRec['edits']
        : Array.isArray(inputRec['ReplacementChunks'])
          ? inputRec['ReplacementChunks']
          : undefined;
      if (!chunks || chunks.length === 0) return [];

      const combinedLines: DiffLine[] = [];
      for (const [idx, chunk] of chunks.entries()) {
        const chunkRec = asRecord(chunk);
        if (!chunkRec) continue;
        const oldText = pickRawString(chunkRec, OLD_TEXT_KEYS);
        const newText = pickRawString(chunkRec, NEW_TEXT_KEYS);
        if (oldText === undefined && newText === undefined) continue;
        const startLine =
          typeof chunkRec['StartLine'] === 'number' && chunkRec['StartLine'] > 0 ? chunkRec['StartLine'] : 1;
        if (idx > 0) {
          combinedLines.push({ kind: 'hunk', text: `@@ chunk ${idx + 1} @@` });
        } else if (typeof chunkRec['StartLine'] === 'number') {
          const end = typeof chunkRec['EndLine'] === 'number' ? chunkRec['EndLine'] : startLine;
          combinedLines.push({ kind: 'hunk', text: `@@ lines ${startLine}-${end} @@` });
        }
        combinedLines.push(...computeLineDiff(oldText ?? '', newText ?? '', startLine));
      }
      return combinedLines.length > 0 ? [makeEditEntry(fallbackPath ?? 'file', combinedLines)] : [];
    },
  },
  {
    id: 'input-diff-pair',
    extract: ({ inputRec, fallbackPath }) => {
      if (!inputRec) return [];
      const oldText = pickRawString(inputRec, OLD_TEXT_KEYS);
      const newText = pickRawString(inputRec, NEW_TEXT_KEYS);
      if (oldText === undefined || newText === undefined) return [];
      return [makeEditEntry(fallbackPath ?? 'file', computeLineDiff(oldText, newText))];
    },
  },
  {
    id: 'result-filediff-or-structured-patch',
    extract: ({ resultRec, fallbackPath }) => {
      if (!resultRec) return [];

      const metadataRec = asRecord(resultRec['metadata']);
      const filediffRec = asRecord(metadataRec?.['filediff']) ?? asRecord(resultRec['filediff']);
      if (filediffRec) {
        const before = pickRawString(filediffRec, ['before', ...OLD_TEXT_KEYS]);
        const after = pickRawString(filediffRec, ['after', ...NEW_TEXT_KEYS]);
        const filePath = pickString(filediffRec, ['file', ...PATH_KEYS]) ?? fallbackPath ?? 'file';
        if (before !== undefined && after !== undefined) {
          return [makeEditEntry(filePath, computeLineDiff(before, after))];
        }
      }

      if (Array.isArray(resultRec['structuredPatch']) && resultRec['structuredPatch'].length > 0) {
        const path = pickString(resultRec, PATH_KEYS) ?? fallbackPath ?? 'file';
        const rawPatchChunks: string[] = [];
        for (const hunk of resultRec['structuredPatch']) {
          const hRec = asRecord(hunk);
          if (!hRec || !Array.isArray(hRec['lines'])) continue;
          const oldStart = typeof hRec['oldStart'] === 'number' ? hRec['oldStart'] : 1;
          const oldLines = typeof hRec['oldLines'] === 'number' ? hRec['oldLines'] : 1;
          const newStart = typeof hRec['newStart'] === 'number' ? hRec['newStart'] : 1;
          const newLines = typeof hRec['newLines'] === 'number' ? hRec['newLines'] : 1;
          rawPatchChunks.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
          for (const line of hRec['lines']) {
            if (typeof line === 'string') rawPatchChunks.push(line);
          }
        }
        if (rawPatchChunks.length > 0) {
          return [makeEditEntry(path, parseUnifiedDiff(rawPatchChunks.join('\n')))];
        }
      }

      const resOld = pickRawString(resultRec, OLD_TEXT_KEYS);
      const resNew = pickRawString(resultRec, NEW_TEXT_KEYS);
      if (resOld !== undefined && resNew !== undefined) {
        const path = pickString(resultRec, PATH_KEYS) ?? fallbackPath ?? 'file';
        return [makeEditEntry(path, computeLineDiff(resOld, resNew))];
      }

      return [];
    },
  },
  {
    id: 'patch-payload',
    extract: ({ block, fallbackPath }) => {
      const patchOrDiff =
        findDiffStringInPayload(block.input) ??
        findDiffStringInPayload(block.result) ??
        findDiffStringInPayload(block.output);
      if (!patchOrDiff) return [];
      if (looksLikeApplyPatch(patchOrDiff)) {
        const parsed = parseApplyPatch(patchOrDiff);
        if (parsed.length > 0) return parsed;
      }
      if (!looksLikeUnifiedDiff(patchOrDiff)) return [];
      return splitMultiFileUnifiedDiff(patchOrDiff, fallbackPath);
    },
  },
  {
    id: 'write-file',
    extract: ({ block, inputRec, fallbackPath }) => {
      if (!inputRec) return [];
      const content = pickRawString(inputRec, WRITE_CONTENT_KEYS);
      if (content === undefined) return [];
      if (fallbackPath === undefined && !isEditOrWriteTool(block)) return [];
      return [makeWriteEntry(fallbackPath ?? 'file', content)];
    },
  },
];

/** A plugin extractor that cannot break the transcript: a throw counts as "not mine". */
function guarded(
  extractor: PluginChangeExtractor<FileChangeEntry, NormalizedToolCallContext>,
): ChangeExtractor {
  return {
    id: extractor.id,
    extract: (context) => {
      try {
        return [...extractor.extract(context)];
      } catch (error) {
        console.warn(`change extractor "${extractor.id}" failed: ${String(error)}`);
        return [];
      }
    },
  };
}

/**
 * The extractors to try, in order; the first that returns entries wins.
 *
 * Plugin extractors run first and the built-ins are the fallback. A plugin that
 * reuses a built-in id replaces it, and a negative priority runs after them. The
 * built-ins stay out of the registry, so load order cannot change the result.
 */
export function activeChangeExtractors(): readonly ChangeExtractor[] {
  const plugins = listRegisteredChangeExtractors<FileChangeEntry, NormalizedToolCallContext>();
  if (plugins.length === 0) return defaultChangeExtractors;
  const replaced = new Set(plugins.map((extractor) => extractor.id));
  const isFallback = (extractor: { readonly priority?: number }): boolean => (extractor.priority ?? 0) < 0;
  return [
    ...plugins.filter((extractor) => !isFallback(extractor)).map(guarded),
    ...defaultChangeExtractors.filter((extractor) => !replaced.has(extractor.id)),
    ...plugins.filter(isFallback).map(guarded),
  ];
}
