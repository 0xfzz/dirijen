import type { Block } from '@dirijen/web-sdk';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { asRecord } from './change-extractors/partial-json.ts';

export type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
export type ToolKind = NonNullable<ToolCallBlock['kind']>;

export interface ToolKindRule {
  readonly kind: ToolKind;
  readonly exact?: readonly string[] | undefined;
  readonly includes?: readonly string[] | undefined;
}

/** Ordered data table classifying adapter-specific tool names into canonical `ToolKind` categories. */
export const DEFAULT_TOOL_KIND_RULES: readonly ToolKindRule[] = [
  { kind: 'think', includes: ['todo', 'plan'] },
  { kind: 'execute', exact: ['sh', 'exec'], includes: ['command', 'bash', 'shell', 'terminal'] },
  { kind: 'search', includes: ['grep', 'find', 'glob', 'search'] },
  { kind: 'delete', exact: ['rm'], includes: ['delete', 'remove', 'unlink'] },
  { kind: 'move', exact: ['mv'], includes: ['move', 'rename'] },
  { kind: 'read', exact: ['ls', 'list'], includes: ['view', 'read', 'list_dir', 'list_files'] },
  { kind: 'edit', includes: ['edit', 'write', 'replace', 'patch'] },
  { kind: 'fetch', includes: ['url', 'web', 'fetch'] },
];

export function resolvedKind(
  kind: ToolKind | undefined,
  name: string,
  rules: readonly ToolKindRule[] = DEFAULT_TOOL_KIND_RULES,
): ToolKind {
  if (kind !== undefined) return kind;
  const lower = name.toLowerCase();
  for (const rule of rules) {
    if (rule.exact?.includes(lower)) return rule.kind;
    if (rule.includes?.some((token) => lower.includes(token))) return rule.kind;
  }
  return 'other';
}

const CANONICAL_TOOL_LABELS: Readonly<Record<string, string>> = {
  read: 'Read',
  read_file: 'Read',
  view: 'Read',
  view_file: 'Read',
  view_file_outline: 'Outline',
  view_outline: 'Outline',
  view_code_item: 'Symbol',
  ls: 'List',
  list: 'List',
  list_dir: 'List',
  list_files: 'List',
  edit: 'Edit',
  edit_file: 'Edit',
  multiedit: 'Edit',
  multi_edit: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'Edit',
  str_replace: 'Edit',
  str_replace_editor: 'Edit',
  update_file: 'Edit',
  write: 'Write',
  write_file: 'Write',
  write_to_file: 'Write',
  create_file: 'Write',
  notebookedit: 'Notebook',
  notebook_edit: 'Notebook',
  apply_patch: 'Patch',
  patch: 'Patch',
  delete: 'Delete',
  delete_file: 'Delete',
  remove_file: 'Delete',
  rm: 'Delete',
  move: 'Move',
  move_file: 'Move',
  rename: 'Move',
  rename_file: 'Move',
  mv: 'Move',
  bash: 'Shell',
  bash_execution: 'Shell',
  shell: 'Shell',
  run_command: 'Shell',
  powershell: 'Shell',
  sh: 'Shell',
  exec: 'Shell',
  terminal: 'Shell',
  grep: 'Search',
  grep_search: 'Search',
  glob: 'Find',
  find: 'Find',
  find_by_name: 'Find',
  web_search: 'Web search',
  search_web: 'Web search',
  websearch: 'Web search',
  web_fetch: 'Fetch',
  webfetch: 'Fetch',
  fetch: 'Fetch',
  read_url_content: 'Fetch',
  task: 'Agent',
  agent: 'Agent',
  todowrite: 'Plan',
  todo_write: 'Plan',
  ask_question: 'Question',
};

/** Normalize adapter-specific tool identifiers into consistent readable labels. */
export function formatToolAction(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') return 'Tool';
  const lower = trimmed.toLowerCase();
  const mapped = CANONICAL_TOOL_LABELS[lower];
  if (mapped !== undefined) return mapped;

  if (lower.startsWith('mcp__')) {
    const parts = trimmed.slice(5).split('__').filter(Boolean);
    if (parts.length >= 2) return `${parts[0]} / ${parts.slice(1).join('_')}`;
  }
  if (lower.startsWith('mcp:')) {
    const parts = trimmed.slice(4).split(':').filter(Boolean);
    if (parts.length >= 2) return `${parts[0]} / ${parts.slice(1).join(':')}`;
  }
  if (trimmed.includes('/') && !trimmed.startsWith('/')) {
    const slashIdx = trimmed.indexOf('/');
    const server = trimmed.slice(0, slashIdx).trim();
    const tool = trimmed.slice(slashIdx + 1).trim();
    if (server !== '' && tool !== '') return `${server} / ${tool}`;
  }
  return trimmed;
}

const EXECUTE_PREVIEW_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'Description',
  'description',
  'toolSummary',
] as const;
const SEARCH_PREVIEW_KEYS = [
  'Query',
  'query',
  'pattern',
  'Pattern',
  'regex',
  'Regex',
  'glob',
  'Glob',
  'SearchPath',
  'SearchDirectory',
  'DirectoryPath',
  'directory_path',
  'path',
] as const;
const FETCH_PREVIEW_KEYS = ['Url', 'url', 'uri', 'Query', 'query'] as const;
const DEFAULT_PREVIEW_KEYS = [
  'AbsolutePath',
  'Path',
  'TargetFile',
  'targetFile',
  'file_path',
  'filePath',
  'notebook_path',
  'DirectoryPath',
  'directory_path',
  'path',
  'filepath',
  'CommandLine',
  'command',
  'cmd',
  'SearchPath',
  'SearchDirectory',
  'Query',
  'query',
  'pattern',
  'Pattern',
  'Url',
  'url',
  'toolSummary',
  'Description',
  'description',
  'skill',
  'subagent_type',
  'title',
  'prompt',
  'question',
] as const;

function clipPreview(text: string): string {
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

const PREVIEW_KEYS_BY_KIND: Partial<Record<ToolKind, readonly string[]>> = {
  execute: EXECUTE_PREVIEW_KEYS,
  search: SEARCH_PREVIEW_KEYS,
  fetch: FETCH_PREVIEW_KEYS,
};

function previewKeysFor(kind: ToolKind | undefined, name: string | undefined): readonly string[] {
  const k = name !== undefined ? resolvedKind(kind, name) : kind;
  return (k !== undefined ? PREVIEW_KEYS_BY_KIND[k] : undefined) ?? DEFAULT_PREVIEW_KEYS;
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

  // Agy titles file tools as `File <path>` (e.g. `File packages/web/src/...`).
  if (
    (kind === 'read' || kind === 'edit' || kind === 'delete' || kind === 'move') &&
    lowerTitle.startsWith('file ')
  ) {
    const fileTail = rawTitle.slice(5).trim();
    if (fileTail !== '') {
      return {
        action: actionLabel,
        target: appendFileCount(formatPreviewValue(primaryPath ?? fileTail), effectiveCount),
      };
    }
  }

  // OpenCode and Codex often put the bare file path or exact command directly in `title`.
  if (
    (kind === 'read' || kind === 'edit' || kind === 'delete' || kind === 'move') &&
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
    kind === 'execute' &&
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

/** Extract human-readable text from common harness tool_result wrappers (Claude, ACP, Codex, Agy, OpenCode). */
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
