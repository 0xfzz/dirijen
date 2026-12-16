/**
 * Session digests: a compact, budget-bounded rendering of one transcript,
 * for pasting into another context window without dragging the whole log
 * along. Pure projection over the messages core already built — the same
 * blocks, rendered tersely (tool calls become one line, thinking is clipped),
 * selected around a query hit, a sequence anchor, or the latest turns.
 */

import type { Block, Message, Session, SessionDigest, SessionDigestOpts } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';

const DEFAULT_MAX_CHARS = 6000;
const MIN_MAX_CHARS = 200;
const THINKING_CHARS = 800;
const TARGET_CHARS = 120;

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The first present field of a tool input, stringified and clipped. */
function inputField(input: unknown, ...keys: string[]): string {
  if (!isRecord(input)) return '';
  for (const key of keys) {
    if (input[key] !== undefined) return stringify(input[key]).slice(0, TARGET_CHARS);
  }
  return '';
}

function toolTarget(block: Extract<Block, { type: 'tool_call' }>): string {
  const located = block.locations?.[0]?.path;
  if (block.title !== undefined) return block.title.slice(0, TARGET_CHARS);
  if (located !== undefined) return located.slice(0, TARGET_CHARS);
  return inputField(block.input, 'path', 'file_path', 'command');
}

/** The text a query searches: message text, tool identity/input, and errors. */
function searchableText(message: Message): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === 'text') parts.push(block.text);
    else if (block.type === 'tool_call') parts.push(block.name, block.title ?? '', stringify(block.input));
    else if (block.type === 'error') parts.push(block.message);
  }
  return parts.join('\n');
}

function renderBlock(block: Block): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'thinking':
      return `[thinking] ${block.text.slice(0, THINKING_CHARS)}`;
    case 'tool_call':
      return `- tool ${block.name}(${toolTarget(block)}) -> ${block.status}`;
    case 'error':
      return `- error: ${block.message}`;
    default:
      return `- [${block.type}]`;
  }
}

function renderMessage(message: Message): string {
  const heading = message.agentId ? `## ${message.role} (${message.agentId})` : `## ${message.role}`;
  return [heading, ...message.blocks.map(renderBlock)].join('\n');
}

/**
 * Selection sharing the transcript's own shape: a group starts at a user
 * message (everything before the first user message is one group), so the
 * last N groups are the last N turns a reader would call them.
 */
function lastTurnMessages(messages: readonly Message[], lastTurns: number): Message[] {
  if (messages.length === 0 || lastTurns <= 0) return [];
  const groupStarts: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === 'user' && index > 0) groupStarts.push(index);
  });
  const starts = [0, ...groupStarts];
  return messages.slice(starts[Math.max(0, starts.length - lastTurns)] ?? 0);
}

function selectMessages(messages: readonly Message[], opts: SessionDigestOpts): Message[] {
  if (opts.aroundSeq !== undefined) {
    let center = 0;
    messages.forEach((message, index) => {
      if (message.seq <= (opts.aroundSeq ?? 0)) center = index;
    });
    const start = Math.max(0, center - 1);
    return messages.slice(start, Math.min(messages.length, center + 3));
  }

  if (opts.query) {
    const needle = opts.query.toLowerCase();
    const wanted = new Set<number>();
    messages.forEach((message, index) => {
      if (searchableText(message).toLowerCase().includes(needle)) {
        wanted.add(index - 1);
        wanted.add(index);
        wanted.add(index + 1);
      }
    });
    const picked = [...wanted]
      .filter((index) => index >= 0 && index < messages.length)
      .sort((a, b) => a - b)
      .map((index) => messages[index])
      .filter((message): message is Message => message !== undefined);
    if (picked.length > 0) return picked;
    // No hit: fall through to the latest turns rather than an empty digest.
  }

  const lastTurns = opts.lastTurns === undefined ? 3 : Math.max(0, Math.floor(opts.lastTurns));
  return lastTurnMessages(messages, lastTurns);
}

export function buildDigest(
  session: Session,
  messages: Message[],
  opts: SessionDigestOpts = {},
): SessionDigest {
  const maxChars =
    opts.maxChars === undefined ? DEFAULT_MAX_CHARS : Math.max(MIN_MAX_CHARS, Math.floor(opts.maxChars));
  const selected = selectMessages(messages, opts);
  const updatedDate = new Date(session.updatedAt).toISOString().slice(0, 10);
  const header = [
    `# ${session.title ?? session.id}`,
    '',
    `- id: ${session.id}`,
    `- adapter: ${session.adapterId}`,
    `- cwd: ${session.cwd}`,
    `- updated: ${updatedDate}`,
  ].join('\n');
  let markdown = [header, ...selected.map(renderMessage)].join('\n\n');
  let truncated = false;
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars)}\n…[truncated]`;
    truncated = true;
  }
  return {
    sessionId: session.id,
    ...(session.title !== undefined ? { title: session.title } : {}),
    adapterId: session.adapterId,
    cwd: session.cwd,
    updatedAt: session.updatedAt,
    markdown,
    chars: markdown.length,
    truncated,
  };
}
