import type { Block } from '@dirijen/web-sdk';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { asRecord } from './change-extractors/partial-json.ts';

export type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
export type ToolKind = NonNullable<ToolCallBlock['kind']>;

export function resolvedKind(kind: ToolKind | undefined, name: string): ToolKind {
  if (kind !== undefined) return kind;
  const lower = name.toLowerCase();
  if (lower.includes('todo') || lower.includes('plan')) return 'think';
  if (
    lower.includes('command') ||
    lower.includes('bash') ||
    lower.includes('shell') ||
    lower === 'sh' ||
    lower === 'exec' ||
    lower === 'terminal'
  ) {
    return 'execute';
  }
  if (
    lower.includes('grep') ||
    lower.includes('find') ||
    lower.includes('glob') ||
    lower.includes('search')
  ) {
    return 'search';
  }
  if (lower.includes('delete') || lower.includes('remove') || lower === 'rm' || lower.includes('unlink')) {
    return 'delete';
  }
  if (lower.includes('move') || lower.includes('rename') || lower === 'mv') return 'move';
  if (
    lower.includes('view') ||
    lower.includes('read') ||
    lower === 'ls' ||
    lower === 'list' ||
    lower.includes('list_dir') ||
    lower.includes('list_files')
  ) {
    return 'read';
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('replace') ||
    lower.includes('patch')
  ) {
    return 'edit';
  }
  if (lower.includes('url') || lower.includes('web') || lower.includes('fetch')) return 'fetch';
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

function previewKeysFor(kind: ToolKind | undefined, name: string | undefined): readonly string[] {
  const k = name !== undefined ? resolvedKind(kind, name) : kind;
  if (k === 'execute') return EXECUTE_PREVIEW_KEYS;
  if (k === 'search') return SEARCH_PREVIEW_KEYS;
  if (k === 'fetch') return FETCH_PREVIEW_KEYS;
  return DEFAULT_PREVIEW_KEYS;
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

  if (Array.isArray(record.questions) && record.questions.length > 0) {
    const firstQ = asRecord(record.questions[0]);
    if (typeof firstQ?.question === 'string' && firstQ.question.trim() !== '') {
      return clipPreview(firstQ.question.replace(/\s+/g, ' ').trim());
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

/** Extract human-readable text from common harness tool_result wrappers (Claude, ACP, Codex, Agy, OpenCode). */
export function extractReadableResult(result: unknown): unknown {
  if (result === undefined) return undefined;
  if (typeof result === 'string') return result;

  if (Array.isArray(result)) {
    const lines: string[] = [];
    for (const item of result) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return result;
      const rec = item as Record<string, unknown>;
      if (rec.type === 'text' && typeof rec.text === 'string') {
        lines.push(rec.text);
        continue;
      }
      if (rec.type === 'content' && typeof rec.content === 'object' && rec.content !== null) {
        const inner = rec.content as Record<string, unknown>;
        if (inner.type === 'text' && typeof inner.text === 'string') {
          lines.push(inner.text);
          continue;
        }
      }
      return result;
    }
    return lines.join('\n');
  }

  if (typeof result === 'object' && result !== null) {
    const rec = result as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length > 0 && keys.every((key) => WRAPPER_RESULT_KEYS.has(key))) {
      const output =
        typeof rec.output === 'string'
          ? rec.output
          : typeof rec.stdout === 'string'
            ? rec.stdout
            : typeof rec.error === 'string'
              ? rec.error
              : undefined;
      const exitCode =
        typeof rec.exitCode === 'number'
          ? rec.exitCode
          : typeof rec.exit_code === 'number'
            ? rec.exit_code
            : undefined;
      if (output !== undefined) {
        if (output === '' && exitCode !== undefined) return `Exit code: ${exitCode}`;
        if (exitCode !== undefined && exitCode !== 0 && !output.includes(`code ${exitCode}`)) {
          return `${output}\n[exit code ${exitCode}]`;
        }
        return output;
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
