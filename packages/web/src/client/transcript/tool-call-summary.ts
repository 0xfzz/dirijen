import { shortPath } from '@dirijen/web-sdk/ui/format';
import { asRecord } from './change-extractors/partial-json.ts';
import {
  formatToolAction,
  previewKeysFor,
  resolvedKind,
  type ToolCallBlock,
  type ToolKind,
  titlePolicyFor,
} from './tool-catalog.ts';

export type { ToolCallBlock, ToolKind, ToolKindRule } from './tool-catalog.ts';
export {
  DEFAULT_TOOL_KIND_RULES,
  formatToolAction,
  resolvedKind,
} from './tool-catalog.ts';

function clipPreview(text: string): string {
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

/** Extract a concise 1-line summary of what the tool did so rows are scannable without expanding. */
export function summarizeToolInput(input: unknown, kind?: ToolKind, name?: string): string | null {
  if (input === undefined || input === null) return null;
  const record = asRecord(input, 0, true);
  if (record === undefined) {
    if (typeof input === 'string') {
      const clean = input.replace(/\s+/g, ' ').trim();
      return clean === '' ? null : clipPreview(clean);
    }
    return null;
  }

  for (const key of previewKeysFor(kind, name)) {
    const raw = record[key];
    let text: string | undefined;
    if (typeof raw === 'string') {
      text = raw;
    } else if (Array.isArray(raw) && raw.every((item) => typeof item === 'string')) {
      text = raw.join(' ');
    }
    if (text === undefined) continue;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean === '') continue;
    const lowerKey = key.toLowerCase();
    const formatted =
      lowerKey.includes('path') || lowerKey.includes('file') || lowerKey.includes('dir')
        ? shortPath(clean, 3)
        : clean;
    return clipPreview(formatted);
  }

  if (Array.isArray(record['questions']) && record['questions'].length > 0) {
    const firstQ = asRecord(record['questions'][0]);
    if (typeof firstQ?.['question'] === 'string' && firstQ['question'].trim() !== '') {
      return clipPreview(firstQ['question'].replace(/\s+/g, ' ').trim());
    }
  }
  return null;
}

function looksLikePathText(raw: string): boolean {
  const clean = raw.trim();
  return clean.startsWith('/') || clean.includes('\\') || /^[^\s]+\/[^\s]+$/.test(clean);
}

function formatPreviewValue(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const formatted = looksLikePathText(clean) ? shortPath(clean, 3) : clean;
  return clipPreview(formatted);
}

function appendFileCount(target: string | undefined, fileCount: number): string | undefined {
  if (target === undefined || fileCount <= 1) return target;
  return `${target} (+${fileCount - 1} ${fileCount - 1 === 1 ? 'file' : 'files'})`;
}

function matchPrefixedTitle(rawTitle: string, prefix: string): string | undefined {
  if (!rawTitle.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
  const nextChar = rawTitle.charAt(prefix.length);
  if (nextChar !== ' ' && nextChar !== ':') return undefined;
  const stripped = rawTitle
    .slice(prefix.length)
    .replace(/^[:\s]+/, '')
    .trim();
  return stripped === '' ? undefined : stripped;
}

export function resolveToolSummary(
  block: ToolCallBlock,
  primaryPath: string | undefined,
  fileCount = 0,
): { action: string; target: string | undefined } {
  const kind = resolvedKind(block.kind, block.name);
  const actionLabel = formatToolAction(block.name);
  const locationPreview =
    block.locations !== undefined && block.locations.length > 0 ? block.locations[0]?.path : undefined;
  const effectiveCount = Math.max(fileCount, block.locations?.length ?? 0);
  const fallbackTarget =
    summarizeToolInput(block.input, block.kind, block.name) ??
    (locationPreview !== undefined ? formatPreviewValue(locationPreview) : undefined) ??
    (primaryPath !== undefined ? shortPath(primaryPath, 3) : undefined);

  const rawTitle = block.title?.trim();
  if (rawTitle === undefined || rawTitle === '') {
    return { action: actionLabel, target: appendFileCount(fallbackTarget ?? undefined, effectiveCount) };
  }

  const lowerTitle = rawTitle.toLowerCase();
  const lowerName = block.name.toLowerCase();
  const lowerAction = actionLabel.toLowerCase();
  if (lowerTitle === lowerName || lowerTitle === lowerAction || lowerTitle === `run ${lowerName}`) {
    return { action: actionLabel, target: appendFileCount(fallbackTarget ?? undefined, effectiveCount) };
  }

  const afterName = matchPrefixedTitle(rawTitle, block.name) ?? matchPrefixedTitle(rawTitle, actionLabel);
  if (afterName !== undefined) {
    return {
      action: actionLabel,
      target: appendFileCount(formatPreviewValue(afterName), effectiveCount),
    };
  }

  // File-kind tools may prefix their title with a verb, or carry the bare path.
  const titlePolicy = titlePolicyFor(kind);
  if (titlePolicy === 'file' && lowerTitle.startsWith('file ')) {
    const fileTail = rawTitle.slice(5).trim();
    if (fileTail !== '') {
      return {
        action: actionLabel,
        target: appendFileCount(formatPreviewValue(primaryPath ?? fileTail), effectiveCount),
      };
    }
  }

  if (
    titlePolicy === 'file' &&
    (looksLikePathText(rawTitle) ||
      primaryPath?.endsWith(rawTitle) === true ||
      (fallbackTarget !== undefined && rawTitle.includes(fallbackTarget.replace(/^…\//, ''))))
  ) {
    return {
      action: actionLabel,
      target: appendFileCount(formatPreviewValue(primaryPath ?? fallbackTarget ?? rawTitle), effectiveCount),
    };
  }

  if (
    titlePolicy === 'command' &&
    fallbackTarget !== undefined &&
    (rawTitle === fallbackTarget || formatPreviewValue(rawTitle) === fallbackTarget)
  ) {
    return { action: actionLabel, target: formatPreviewValue(fallbackTarget) };
  }

  const candidate =
    (locationPreview !== undefined ? formatPreviewValue(locationPreview) : undefined) ??
    (primaryPath !== undefined ? shortPath(primaryPath, 3) : undefined) ??
    summarizeToolInput(block.input, block.kind, block.name) ??
    undefined;

  const target =
    candidate !== undefined && !rawTitle.includes(candidate.replace(/^…\//, ''))
      ? appendFileCount(candidate, effectiveCount)
      : undefined;
  return { action: rawTitle, target };
}

export function isEmptyPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.keys(value).length === 0;
}

const WRAPPER_RESULT_KEYS = new Set([
  'output',
  'metadata',
  'exitCode',
  'exit_code',
  'exit',
  'truncated',
  'error',
  'stdout',
  'stderr',
]);

/**
 * Join the text of an ACP-style content list (`[{type:'text',text}]` or
 * `[{type:'content',content:{type:'text',text}}]`), or return `undefined`
 * when any entry is not plain text (a diff, a resource, …).
 */
function readableTextFromContent(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value;
  if (!Array.isArray(value)) return undefined;
  const lines: string[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
    const rec = item as Record<string, unknown>;
    if (rec['type'] === 'text' && typeof rec['text'] === 'string') {
      lines.push(rec['text']);
      continue;
    }
    if (rec['type'] === 'content' && typeof rec['content'] === 'object' && rec['content'] !== null) {
      const inner = rec['content'] as Record<string, unknown>;
      if (inner['type'] === 'text' && typeof inner['text'] === 'string') {
        lines.push(inner['text']);
        continue;
      }
    }
    return undefined;
  }
  return lines.join('\n');
}

function withExitCode(text: string, exitCode: number | undefined): string {
  if (exitCode !== undefined && exitCode !== 0 && !text.includes(`code ${exitCode}`)) {
    return `${text}\n[exit code ${exitCode}]`;
  }
  return text;
}

/** Extract human-readable text from common tool result envelopes. */
export function extractReadableResult(result: unknown): unknown {
  if (result === undefined) return undefined;
  if (typeof result === 'string') return result;

  if (Array.isArray(result)) {
    return readableTextFromContent(result) ?? result;
  }

  if (typeof result === 'object' && result !== null) {
    const rec = result as Record<string, unknown>;
    const keys = Object.keys(rec);
    const metaRec =
      typeof rec['metadata'] === 'object' && rec['metadata'] !== null && !Array.isArray(rec['metadata'])
        ? (rec['metadata'] as Record<string, unknown>)
        : undefined;
    const exitCode =
      typeof rec['exitCode'] === 'number'
        ? rec['exitCode']
        : typeof rec['exit_code'] === 'number'
          ? rec['exit_code']
          : typeof rec['exit'] === 'number'
            ? rec['exit']
            : typeof metaRec?.['exitCode'] === 'number'
              ? metaRec['exitCode']
              : typeof metaRec?.['exit_code'] === 'number'
                ? metaRec['exit_code']
                : typeof metaRec?.['exit'] === 'number'
                  ? metaRec['exit']
                  : undefined;
    const directOutput =
      typeof rec['output'] === 'string' && rec['output'] !== ''
        ? rec['output']
        : typeof rec['stdout'] === 'string' && rec['stdout'] !== ''
          ? rec['stdout']
          : typeof rec['error'] === 'string' && rec['error'] !== ''
            ? rec['error']
            : undefined;

    // The wrapper carries no text of its own, but its `content` does: some
    // agents ship metadata-only `rawOutput` merged with ACP `content`, so the
    // result text lives there. Show it instead of the metadata blob.
    if (directOutput === undefined) {
      const contentText = readableTextFromContent(rec['content']);
      if (contentText !== undefined && contentText !== '') {
        return withExitCode(contentText, exitCode);
      }
    }

    if (keys.length > 0 && keys.every((key) => WRAPPER_RESULT_KEYS.has(key))) {
      const output =
        typeof rec['output'] === 'string'
          ? rec['output']
          : typeof rec['stdout'] === 'string'
            ? rec['stdout']
            : typeof rec['error'] === 'string'
              ? rec['error']
              : undefined;
      if (output !== undefined) {
        if (output === '' && exitCode !== undefined) return `Exit code: ${exitCode}`;
        return withExitCode(output, exitCode);
      }
    }
  }

  return result;
}

export function isDuplicateOutputAndResult(output: string, normalizedResult: unknown): boolean {
  if (typeof normalizedResult !== 'string') return false;
  const trimmedOut = output.trim();
  const trimmedRes = normalizedResult.trim();
  if (trimmedOut === '' || trimmedRes === '') return false;
  return trimmedOut === trimmedRes || trimmedOut.includes(trimmedRes);
}
