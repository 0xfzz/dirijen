/**
 * Pure CLI rendering helpers (sourced by `cli/commands.ts`): relative ages,
 * transcript line rendering (`text`/`compact`/`markdown`), and search hits.
 * Input parsing lives in `cli/parsing.ts`. No runtime or host I/O.
 */
import type { Message, SessionSearchHit } from '@dirijen/protocol';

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

/** The thing a tool call acted on: its location, else a known input field, else its title. */
function toolTarget(block: ToolCallBlock, truncate: TruncateFn): string | undefined {
  const location = block.locations?.[0];
  if (location?.path)
    return location.line !== undefined ? `${location.path}:${location.line}` : location.path;
  const input = block.input;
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

/** One line for a tool call: `name(target) -> status`, plus its output cut to 200 chars. */
function compactToolLine(block: ToolCallBlock, truncate: TruncateFn): string {
  const target = toolTarget(block, truncate);
  const head = target ? `${block.name}(${target})` : block.name;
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
    const pointer = snippet.pointer
      ? ` [${snippet.pointer.sessionId}:L${snippet.pointer.startLine}-L${snippet.pointer.endLine}]`
      : '';
    lines.push(`  [${snippet.role} #${snippet.seq}] ${snippet.excerpt}${pointer}`);
  }
  return lines;
}
