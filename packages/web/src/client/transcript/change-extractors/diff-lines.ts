import { languageFromPath } from '../../../shared/file-kind.ts';
import { diffEngine } from '../../lib/engines/diff.ts';
import { asRecord, DIFF_TEXT_KEYS, pickString } from './partial-json.ts';
import type { DiffLine, FileChangeEntry } from './types.ts';

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function summarizeDiffLines(lines: readonly DiffLine[]): {
  addedLines: number;
  removedLines: number;
} {
  let addedLines = 0;
  let removedLines = 0;
  for (const line of lines) {
    if (line.kind === 'add') addedLines += 1;
    else if (line.kind === 'remove') removedLines += 1;
  }
  return { addedLines, removedLines };
}

export function makeEditEntry(path: string, diffLines: readonly DiffLine[]): FileChangeEntry {
  return {
    mode: 'edit',
    path,
    language: languageFromPath(path),
    diffLines,
    ...summarizeDiffLines(diffLines),
  };
}

export function makeWriteEntry(path: string, content: string): FileChangeEntry {
  const lineCount = content === '' ? 0 : splitLines(content).length;
  return {
    mode: 'write',
    path,
    language: languageFromPath(path),
    content,
    addedLines: lineCount,
    removedLines: 0,
  };
}

/** Compute a concise line-by-line diff between two snippets via the shared diff engine. */
export function computeLineDiff(oldText: string, newText: string, startLine = 1): DiffLine[] {
  return diffEngine.computeLineDiff(oldText, newText, startLine);
}

/** Parse standard unified diff (`@@ -a,b +c,d @@`, `+`, `-`, context) into typed lines with line numbers. */
export function parseUnifiedDiff(unified: string): DiffLine[] {
  return diffEngine.parseUnifiedDiff(unified);
}

export function parseCodexApplyPatch(patchText: string): FileChangeEntry[] {
  const lines = splitLines(patchText);
  const entries: FileChangeEntry[] = [];
  let currentPath: string | null = null;
  let currentMode: 'edit' | 'write' | 'diff' = 'edit';
  let currentLines: DiffLine[] = [];

  const flush = (): void => {
    if (!currentPath || currentLines.length === 0) return;
    if (currentMode === 'write' && currentLines.every((l) => l.kind === 'add')) {
      const content = currentLines.map((l) => l.text).join('\n');
      entries.push({
        mode: 'write',
        path: currentPath,
        language: languageFromPath(currentPath),
        content,
        addedLines: currentLines.length,
        removedLines: 0,
      });
    } else {
      const { addedLines, removedLines } = summarizeDiffLines(currentLines);
      entries.push({
        mode: 'diff',
        path: currentPath,
        language: languageFromPath(currentPath),
        diffLines: currentLines,
        addedLines,
        removedLines,
      });
    }
  };

  for (const line of lines) {
    if (line.startsWith('*** Begin Patch') || line.startsWith('*** End Patch')) continue;
    if (line.startsWith('*** Update File: ')) {
      flush();
      currentPath = line.slice('*** Update File: '.length).trim();
      currentMode = 'edit';
      currentLines = [];
      continue;
    }
    if (line.startsWith('*** Add File: ')) {
      flush();
      currentPath = line.slice('*** Add File: '.length).trim();
      currentMode = 'write';
      currentLines = [];
      continue;
    }
    if (line.startsWith('*** Delete File: ')) {
      flush();
      currentPath = line.slice('*** Delete File: '.length).trim();
      currentMode = 'diff';
      currentLines = [];
      continue;
    }
    if (line.startsWith('*** Move to: ')) {
      currentLines.push({ kind: 'meta', text: line });
      continue;
    }
    if (!currentPath) continue;
    if (line.startsWith('@@')) {
      currentLines.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      currentLines.push({ kind: 'add', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      currentLines.push({ kind: 'remove', text: line.slice(1) });
    } else {
      currentLines.push({ kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line });
    }
  }
  flush();
  return entries;
}

export function splitMultiFileUnifiedDiff(diffText: string, fallbackPath?: string): FileChangeEntry[] {
  const lines = splitLines(diffText);
  const chunks: Array<{ path: string; rawLines: string[] }> = [];
  let current: { path: string; rawLines: string[] } | null = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) chunks.push(current);
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      current = { path: match?.[2] ?? fallbackPath ?? 'patch', rawLines: [line] };
      continue;
    }
    if (!current) {
      let detectedPath = fallbackPath ?? 'patch';
      if (line.startsWith('+++ b/')) detectedPath = line.slice(6).trim();
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null') detectedPath = line.slice(4).trim();
      current = { path: detectedPath, rawLines: [] };
    } else if (line.startsWith('+++ b/') && (current.path === 'patch' || current.path === fallbackPath)) {
      current.path = line.slice(6).trim();
    } else if (line.startsWith('+++ ') && line !== '+++ /dev/null' && current.path === 'patch') {
      current.path = line.slice(4).trim();
    }
    current.rawLines.push(line);
  }
  if (current) chunks.push(current);

  return chunks
    .map((chunk): FileChangeEntry | null => {
      const diffLines = parseUnifiedDiff(chunk.rawLines.join('\n'));
      const hasDiffSignal = diffLines.some(
        (line) => line.kind === 'hunk' || line.kind === 'add' || line.kind === 'remove',
      );
      if (!hasDiffSignal) return null;
      const { addedLines, removedLines } = summarizeDiffLines(diffLines);
      return {
        mode: 'diff',
        path: chunk.path,
        language: languageFromPath(chunk.path),
        diffLines,
        addedLines,
        removedLines,
      };
    })
    .filter((entry): entry is FileChangeEntry => entry !== null);
}

export function looksLikeCodexApplyPatch(text: string): boolean {
  return (
    text.includes('*** Begin Patch') &&
    (text.includes('*** Update File: ') ||
      text.includes('*** Add File: ') ||
      text.includes('*** Delete File: '))
  );
}

export function looksLikeUnifiedDiff(text: string): boolean {
  return (
    /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text) ||
    /^diff --git /m.test(text) ||
    (/^--- .+\r?\n\+\+\+ /m.test(text) && /^(?:\+|-|@@)/m.test(text))
  );
}

export function findDiffStringInPayload(value: unknown): string | undefined {
  if (typeof value === 'string') {
    if (looksLikeCodexApplyPatch(value) || looksLikeUnifiedDiff(value)) return value;
    return undefined;
  }
  const rec = asRecord(value);
  if (!rec) return undefined;
  const direct = pickString(rec, DIFF_TEXT_KEYS);
  if (direct && (looksLikeCodexApplyPatch(direct) || looksLikeUnifiedDiff(direct))) return direct;
  const details = asRecord(rec.details);
  const fromDetails = pickString(details, DIFF_TEXT_KEYS);
  if (fromDetails && (looksLikeCodexApplyPatch(fromDetails) || looksLikeUnifiedDiff(fromDetails))) {
    return fromDetails;
  }
  const metadata = asRecord(rec.metadata);
  const fromMetadata = pickString(metadata, DIFF_TEXT_KEYS);
  if (fromMetadata && (looksLikeCodexApplyPatch(fromMetadata) || looksLikeUnifiedDiff(fromMetadata))) {
    return fromMetadata;
  }
  const inputStr = typeof rec.input === 'string' ? rec.input : undefined;
  if (inputStr && (looksLikeCodexApplyPatch(inputStr) || looksLikeUnifiedDiff(inputStr))) return inputStr;
  return undefined;
}
