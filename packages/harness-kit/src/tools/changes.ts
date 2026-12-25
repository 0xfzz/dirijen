/**
 * File-change extraction for adapter tool payloads. Converts generic structured
 * shapes (old/new pairs, edit chunks, ACP diff blocks, unified diffs) into
 * canonical `ToolFileChange` values; harness-specific patch syntaxes and field
 * tables come from `ToolPayloadFormat` hooks (see `formats.ts`).
 */
import type { ToolFileChange } from '@dirijen/protocol/adapter';
import { isRecord } from '../data/get.ts';
import {
  editChange,
  looksLikeUnifiedDiff,
  pickRawString,
  pickString,
  splitUnifiedByFile,
  writeChange,
} from './changes-core.ts';
import { changeFromUnifiedDiff, summarizeUnifiedDiff } from './diff-lines.ts';
import {
  DEFAULT_TOOL_FORMATS,
  resolveToolKeys,
  type ToolChangeContext,
  type ToolPayloadFormat,
} from './formats.ts';

export { unifiedDiffFor } from './changes-core.ts';
export { summarizeUnifiedDiff } from './diff-lines.ts';

function activeFormats(formats: readonly ToolPayloadFormat[] | undefined): readonly ToolPayloadFormat[] {
  return formats ?? DEFAULT_TOOL_FORMATS;
}

function changesFromPatchString(
  text: string | undefined,
  fallbackPath: string | undefined,
  formats: readonly ToolPayloadFormat[],
): ToolFileChange[] {
  if (!text) return [];
  for (const format of formats) {
    const parsed = format.parsePatchText?.(text, fallbackPath) ?? [];
    if (parsed.length > 0) return parsed;
  }
  if (looksLikeUnifiedDiff(text)) return splitUnifiedByFile(text, fallbackPath);
  return [];
}

function contextFor(
  formats: readonly ToolPayloadFormat[],
  opts: { allowWrite?: boolean; fallbackPath?: string | undefined },
): ToolChangeContext {
  return {
    keys: resolveToolKeys(formats),
    allowWrite: opts.allowWrite === true,
    ...(opts.fallbackPath !== undefined ? { fallbackPath: opts.fallbackPath } : {}),
    editChange,
    writeChange,
    pickString,
    pickRawString,
    changesFromPatchString: (text, fallbackPath) => changesFromPatchString(text, fallbackPath, formats),
  };
}

export interface ToolChangeOptions {
  allowWrite?: boolean;
  fallbackPath?: string;
  /** Adapter-owned formats; omitted uses the built-in compatibility preset. */
  formats?: readonly ToolPayloadFormat[];
}

/** Extract file changes from a tool input payload. */
export function toolFileChangesFromInput(value: unknown, opts: ToolChangeOptions = {}): ToolFileChange[] {
  const formats = activeFormats(opts.formats);
  if (typeof value === 'string') return changesFromPatchString(value, opts.fallbackPath, formats);
  if (!isRecord(value)) return [];
  const context = contextFor(formats, opts);
  const { keys } = context;

  for (const format of formats) {
    const changes = format.extractInput?.(value, context) ?? [];
    if (changes.length > 0) return changes;
  }

  const path = pickString(value, keys.path) ?? opts.fallbackPath;
  const changes: ToolFileChange[] = [];
  const chunks = Array.isArray(value['edits']) ? value['edits'] : undefined;
  if (chunks) {
    for (const chunk of chunks) {
      if (!isRecord(chunk)) continue;
      const chunkPath = pickString(chunk, keys.path) ?? path ?? 'file';
      const oldText = pickRawString(chunk, keys.oldText);
      const newText = pickRawString(chunk, keys.newText);
      if (oldText !== undefined || newText !== undefined) {
        changes.push(editChange(chunkPath, oldText, newText));
      }
    }
    if (changes.length > 0) return changes;
  }
  const oldText = pickRawString(value, keys.oldText);
  const newText = pickRawString(value, keys.newText);
  if (oldText !== undefined && newText !== undefined && path) {
    return [editChange(path, oldText, newText)];
  }
  for (const key of keys.diffText) {
    const patch = typeof value[key] === 'string' ? (value[key] as string) : undefined;
    const fromPatch = changesFromPatchString(patch, path, formats);
    if (fromPatch.length > 0) return fromPatch;
  }
  if (opts.allowWrite) {
    const content = pickRawString(value, keys.writeContent);
    if (content !== undefined && path) return [writeChange(path, content)];
    if (typeof value['content'] === 'string' && path) return [writeChange(path, value['content'])];
  }
  return changes;
}

export interface ToolResultChangeOptions {
  formats?: readonly ToolPayloadFormat[];
}

/** Extract file changes from a tool result payload. */
export function toolFileChangesFromResult(
  value: unknown,
  fallbackPath?: string,
  opts: ToolResultChangeOptions = {},
): ToolFileChange[] {
  const formats = activeFormats(opts.formats);
  const keys = resolveToolKeys(opts.formats);
  if (typeof value === 'string') return changesFromPatchString(value, fallbackPath, formats);
  if (Array.isArray(value)) {
    const out: ToolFileChange[] = [];
    for (const item of value) {
      if (!isRecord(item)) continue;
      const type = item['type'];
      if (type === 'diff') {
        const path = pickString(item, keys.path) ?? fallbackPath ?? 'file';
        const oldText = pickRawString(item, keys.oldText);
        const newText = pickRawString(item, keys.newText);
        const unified = pickString(item, keys.diffText);
        if (unified && !oldText && !newText) {
          const counts = summarizeUnifiedDiff(unified);
          out.push({ path, change: 'edit', unified, ...counts });
        } else if (oldText !== undefined || newText !== undefined) {
          out.push(editChange(path, oldText, newText));
        }
      }
    }
    if (out.length > 0) return out;
  }
  if (!isRecord(value)) return [];
  const context = contextFor(formats, {
    ...(fallbackPath !== undefined ? { fallbackPath } : {}),
  });
  for (const format of formats) {
    const extracted = format.extractResult?.(value, context) ?? [];
    if (extracted.length > 0) return extracted;
  }
  const out: ToolFileChange[] = [];
  if (value['type'] === 'diff') {
    const path = pickString(value, keys.path) ?? fallbackPath ?? 'file';
    const oldText = pickRawString(value, keys.oldText);
    const newText = pickRawString(value, keys.newText);
    const unified = pickString(value, keys.diffText);
    if (unified && !oldText && !newText) return [changeFromUnifiedDiff(path, unified)];
    if (oldText !== undefined || newText !== undefined) return [editChange(path, oldText, newText)];
    if (unified !== undefined) return [changeFromUnifiedDiff(path, unified)];
  }
  if (value['content'] !== undefined) {
    out.push(...toolFileChangesFromResult(value['content'], fallbackPath, opts));
  }
  const path = pickString(value, keys.path) ?? fallbackPath;
  const resultOld = pickRawString(value, keys.oldText);
  const resultNew = pickRawString(value, keys.newText);
  if (resultOld !== undefined && resultNew !== undefined) {
    out.push(editChange(path ?? 'file', resultOld, resultNew));
  }
  if (out.length > 0) return out;
  for (const key of keys.diffText) {
    const patch = typeof value[key] === 'string' ? (value[key] as string) : undefined;
    const parsed = changesFromPatchString(patch, path, formats);
    if (parsed.length > 0) return parsed;
  }
  return [];
}
