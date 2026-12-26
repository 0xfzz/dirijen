/**
 * Pure CLI rendering helpers (sourced by `cli/commands.ts`): relative ages,
 * transcript line rendering (`text`/`compact`/`markdown`), and search hits.
 * Input parsing lives in `cli/parsing.ts`. No runtime or host I/O.
 */
import type { Message, SessionSearchHit, SessionSnippet } from '@dirijen/protocol';

export type TruncateFn = (text: string, maxLen: number) => string;

/** A short relative age for a millisecond timestamp: `just now`, `5m ago`, … */
export function relativeAge(updatedAt: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return `${Math.floor(days / 7)}w ago`;
}

type ToolCallBlock = Extract<Message['blocks'][number], { type: 'tool_call' }>;

function activitySubjectText(block: ToolCallBlock): string | undefined {
  const subject = block.activity?.subject;
  if (subject === undefined || subject.type === 'none') return undefined;
  switch (subject.type) {
    case 'file':
      return subject.line !== undefined ? `${subject.path}:${subject.line}` : subject.path;
    case 'files':
      return subject.paths[0];
    case 'command':
      return subject.command;
    case 'search':
      return subject.query;
    case 'url':
      return subject.url;
    case 'question':
      return subject.question;
    case 'agent':
      return subject.title ?? subject.agentId;
    case 'text':
      return subject.text;
    default:
      return undefined;
  }
}

/** The thing a tool call acted on: canonical subject, else location, input, or title. */
function toolTarget(block: ToolCallBlock, truncate: TruncateFn): string | undefined {
  const canonical = activitySubjectText(block);
  if (canonical !== undefined && canonical !== '') return truncate(canonical.replace(/\s+/g, ' ').trim(), 80);
  const location = block.locations?.[0];
  if (location?.path)
    return location.line !== undefined ? `${location.path}:${location.line}` : location.path;
  const input = block.activity?.input ?? block.input;
  if (typeof input === 'string' && input.trim()) return truncate(input.replace(/\s+/g, ' ').trim(), 80);
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    for (const key of [
      'path',
      'file',
      'filePath',
      'file_path',
      'command',
      'cmd',
      'url',
      'query',
      'pattern',
      'name',
      'target',
    ]) {
      const value = record[key];
      if (typeof value === 'string' && value) return value;
      if (typeof value === 'number') return String(value);
    }
  }
  return block.title ?? undefined;
}

/** One line for a tool call: `label(target) -> status`, plus its output cut to 200 chars. */
function compactToolLine(block: ToolCallBlock, truncate: TruncateFn): string {
  const label = block.activity?.label ?? block.name;
  const target = toolTarget(block, truncate);
  const head = target ? `${label}(${target})` : label;
  const checklist = block.activity?.content?.find((item) => item.type === 'checklist');
  if (checklist && checklist.type === 'checklist') {
    const done = checklist.items.filter((item) => item.status === 'done').length;
    return `${head} -> ${block.status} [${done}/${checklist.items.length} done]`;
  }
  const output = block.output ?? (typeof block.result === 'string' ? block.result : undefined);
  const shown = output ? ` ${truncate(output.replace(/\s+/g, ' ').trim(), 200)}` : '';
  return `${head} -> ${block.status}${shown}`;
}

/**
 * Render a transcript to output lines. In text mode (the default) this is the
 * long-standing `read` shape line for line; `compact` collapses tool calls to
 * one line each, and `markdown` renders a Markdown transcript instead.
 */
export function renderTranscriptCore(
  messages: readonly Message[],
  opts: { compact?: boolean; markdown?: boolean },
  truncate: TruncateFn,
): string[] {
  const lines: string[] = [];
  for (const message of messages) {
    const who = `[${message.role}${message.agentId ? `:${message.agentId}` : ''}]`;
    if (opts.markdown) lines.push(`## ${message.role}${message.agentId ? `:${message.agentId}` : ''}`);
    else lines.push(who);
    for (const block of message.blocks) {
      if (block.type === 'text') {
        lines.push(block.text);
      } else if (block.type === 'tool_call') {
        lines.push(
          opts.markdown || opts.compact
            ? `  ${compactToolLine(block, truncate)}`
            : `  tool ${block.name}: ${block.status}`,
        );
      } else if (block.type === 'error') {
        lines.push(opts.markdown ? `- error: ${block.message}` : `  error: ${block.message}`);
      } else if (opts.markdown) {
        lines.push(block.type === 'diff' ? `- diff ${block.path}` : `- [${block.type}]`);
      } else {
        lines.push(`  [${block.type}]`);
      }
    }
  }
  return lines;
}

function formatPointerRef(sessionId: string, startLine: number, endLine: number): string {
  return endLine <= startLine ? `${sessionId}:L${startLine}` : `${sessionId}:L${startLine}-L${endLine}`;
}

function formatSnippetLine(sessionId: string, snippet: SessionSnippet): string {
  const roleTag =
    snippet.blockType !== undefined && snippet.blockType !== snippet.role
      ? `${snippet.role}/${snippet.blockType}`
      : snippet.role;
  const range = snippet.pointer
    ? { startLine: snippet.pointer.startLine, endLine: snippet.pointer.endLine }
    : snippet.blockRange;
  const pointer =
    range !== undefined ? `(${formatPointerRef(sessionId, range.startLine, range.endLine)})` : '';
  const linePrefix = snippet.line !== undefined ? `${snippet.line}: ` : '';
  if (pointer !== '' || snippet.blockType !== undefined) {
    return `  ${pointer !== '' ? `${pointer} ` : ''}[${roleTag}] ${linePrefix}${snippet.excerpt}`;
  }
  return `  [${snippet.role} #${snippet.seq}] ${snippet.excerpt}`;
}

/** The lines for one search hit: id, harness, age, title, cwd, then its snippets. */
export function formatSearchHit(
  hit: SessionSearchHit,
  opts: { snippets?: number; now?: number } = {},
): string[] {
  const snippets = opts.snippets === undefined ? hit.snippets : hit.snippets.slice(0, opts.snippets);
  const lines = [
    `${hit.sessionId}  ${hit.adapterId}  ${relativeAge(hit.updatedAt, opts.now)}  ${hit.title ?? '(untitled)'}`,
    `  ${hit.cwd}`,
  ];
  for (const snippet of snippets) {
    lines.push(formatSnippetLine(hit.sessionId, snippet));
  }
  return lines;
}
