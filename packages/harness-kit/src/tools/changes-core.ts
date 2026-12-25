/**
 * Generic file-change primitives: path/text field picking, edit/write change
 * construction, and standard unified-diff splitting. Harness-specific patch
 * syntaxes and field alias tables live in `formats.ts` behind
 * `ToolPayloadFormat` hooks.
 */
import type { ToolFileChange } from '@dirijen/protocol/adapter';
import { createPatch } from 'diff';
import { summarizeUnifiedDiff } from './diff-lines.ts';

export function pickString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

export function pickRawString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export function unifiedDiffFor(
  oldText: string,
  newText: string,
  path = 'file',
): { unified: string; addedLines: number; removedLines: number } {
  const unified = createPatch(path, oldText, newText, '', '', { context: 3 });
  return { unified, ...summarizeUnifiedDiff(unified) };
}

export function editChange(
  path: string,
  oldText: string | undefined,
  newText: string | undefined,
  change: ToolFileChange['change'] = 'edit',
): ToolFileChange {
  const diff = unifiedDiffFor(oldText ?? '', newText ?? '', path);
  return {
    path,
    change,
    unified: diff.unified,
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
  };
}

export function writeChange(path: string, content: string): ToolFileChange {
  const unified =
    content === ''
      ? ''
      : `@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${content
          .split(/\r?\n/)
          .map((line) => `+${line}`)
          .join('\n')}`;
  return {
    path,
    change: 'create',
    ...(unified !== '' ? { unified } : {}),
    addedLines: content === '' ? 0 : content.split(/\r?\n/).length,
    removedLines: 0,
  };
}

export function splitUnifiedByFile(diffText: string, fallbackPath?: string): ToolFileChange[] {
  const lines = diffText.replace(/\r\n/g, '\n').split('\n');
  const chunks: Array<{ path: string; lines: string[] }> = [];
  let current: { path: string; lines: string[] } | null = null;
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) chunks.push(current);
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = { path: match?.[2] ?? fallbackPath ?? 'patch', lines: [line] };
      continue;
    }
    if (!current) current = { path: fallbackPath ?? 'patch', lines: [] };
    if (line.startsWith('+++ b/')) current.path = line.slice(6).trim();
    else if (line.startsWith('+++ ') && line !== '+++ /dev/null' && current.path === 'patch') {
      current.path = line.slice(4).trim();
    }
    current.lines.push(line);
  }
  if (current) chunks.push(current);
  const out: ToolFileChange[] = [];
  for (const chunk of chunks) {
    const unified = chunk.lines.join('\n');
    if (!/^[+-]/m.test(unified) && !unified.includes('@@')) continue;
    const counts = summarizeUnifiedDiff(unified);
    out.push({
      path: chunk.path,
      change: /^--- \/dev\/null/m.test(unified) ? 'create' : 'edit',
      unified,
      ...counts,
    });
  }
  return out;
}

/** True when text looks like a standard unified or git diff. */
export function looksLikeUnifiedDiff(text: string): boolean {
  return /^@@ /m.test(text) || /^diff --git /m.test(text) || /^--- .+\n\+\+\+ /m.test(text);
}
