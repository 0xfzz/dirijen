/**
 * The transcript projector (FR-9).
 *
 * The transcript is a **projection** of the ordered stream, never a second
 * source of truth: `project(store.readLog())` reproduces the conversation
 * exactly, so a UI can reopen a thread without re-running the harness and the
 * two can never drift.
 *
 * Three details make a thread readable rather than a dump:
 *   - a tool call is **one block whose status changes** (`in_progress -> ok`),
 *     not two unrelated events;
 *   - a subagent's output is **its own messages** (keyed by `agentId`), so it
 *     never reads as the main agent talking;
 *   - a rollback **cuts the projection**, it does not rewrite the log: the turns
 *     are still there, just not shown.
 */

import type { StreamItem } from '../contract/events.ts';
import type { Block, Message, MessageOpts, MessageRole } from '../contract/message.ts';

type Where = { seq: number; at: number; sessionId: string; turnId?: string; agentId?: string };
type AgentEvent = Exclude<StreamItem, { stream: 'runtime' }>['event'];
type RuntimeEvent = Extract<StreamItem, { stream: 'runtime' }>['event'];

interface Builder {
  messages: Message[];
  /**
   * The assistant message currently receiving deltas, per author: the main agent
   * is keyed by `undefined`, each subagent by its `agentId`.
   */
  current: Map<string | undefined, Message>;
  /** Message currently being filled by a `tool.call` awaiting its result. */
  toolOwner: Map<string, Message>;
  /** The model for the current turn: requested on `prompt.submitted`, then overridden by what the harness REPORTS. */
  model: string | undefined;
  /** Where each core turn began, so a rollback can cut the projection there. */
  turnStart: Map<string, number>;
}

function newBuilder(): Builder {
  return { messages: [], current: new Map(), toolOwner: new Map(), model: undefined, turnStart: new Map() };
}

function startMessage(b: Builder, where: Where, role: MessageRole): Message {
  const message: Message = {
    id: `msg_${where.seq}`,
    sessionId: where.sessionId,
    seq: where.seq,
    at: where.at,
    role,
    blocks: [],
  };
  if (where.turnId) message.turnId = where.turnId;
  if (where.agentId) message.agentId = where.agentId;
  b.messages.push(message);
  return message;
}

function assistantFor(b: Builder, where: Where): Message {
  let message = b.current.get(where.agentId);
  if (!message) {
    message = startMessage(b, where, 'assistant');
    if (b.model && !where.agentId) message.model = b.model;
    b.current.set(where.agentId, message);
  }
  return message;
}

/** The main agent's open message ends; a subagent's stays open for its own deltas. */
const closeMainMessage = (b: Builder): void => {
  b.current.delete(undefined);
};

/** Append to the trailing block of the same kind, else start a new one. */
function appendText(message: Message, kind: 'text' | 'thinking', text: string): void {
  const last = message.blocks[message.blocks.length - 1];
  if (last && last.type === kind) {
    last.text += text;
    return;
  }
  message.blocks.push(kind === 'text' ? { type: 'text', text } : { type: 'thinking', text });
}

/** Merge a partial block into the current block of the same type, if any. */
function mergeUsage(message: Message, usage: Record<string, unknown>): void {
  const last = message.blocks[message.blocks.length - 1];
  if (last && last.type === 'usage') {
    Object.assign(last, usage);
    return;
  }
  message.blocks.push({ type: 'usage', ...usage } as Block);
}

/** A handler per event type (Strategy). A type with no entry is not in the thread. */
type Handlers<E extends { type: string }> = {
  [T in E['type']]?: (builder: Builder, event: Extract<E, { type: T }>, where: Where) => void;
};

/** Set the outcome on every attention block raised for `requestId`. */
function settleAttention(builder: Builder, requestId: string, outcome: unknown): void {
  for (const message of builder.messages) {
    for (const block of message.blocks) {
      if (block.type === 'attention' && block.requestId === requestId) {
        block.outcome = outcome as typeof block.outcome;
      }
    }
  }
}

/** Find a background task's block, wherever it landed. */
function findTaskBlock(builder: Builder, taskId: string): Extract<Block, { type: 'task' }> | undefined {
  for (const message of builder.messages) {
    for (const block of message.blocks) {
      if (block.type === 'task' && block.taskId === taskId) return block;
    }
  }
  return undefined;
}

/** Find the tool block for `id`, wherever it landed. */
function findToolBlock(builder: Builder, id: string): Extract<Block, { type: 'tool_call' }> | undefined {
  const owner =
    builder.toolOwner.get(id) ??
    [...builder.messages]
      .reverse()
      .find((m) => m.blocks.some((block) => block.type === 'tool_call' && block.id === id));
  const block = owner?.blocks.find((b) => b.type === 'tool_call' && b.id === id);
  return block && block.type === 'tool_call' ? block : undefined;
}

/** Session bookkeeping does not appear in the thread, so most runtime events have no entry. */
const RUNTIME: Handlers<RuntimeEvent> = {
  'prompt.submitted'(builder, event, where) {
    builder.turnStart.set(event.turnId, where.seq);
    const message = startMessage(builder, { ...where, turnId: event.turnId, agentId: undefined }, 'user');
    message.blocks.push({ type: 'text', text: event.text });
    // The next agent activity opens a fresh assistant message.
    builder.current.clear();
    builder.model = event.model;
  },
  'steer.sent'(builder, event, where) {
    const message = startMessage(builder, { ...where, turnId: event.turnId, agentId: undefined }, 'user');
    message.blocks.push({ type: 'text', text: event.text });
    closeMainMessage(builder);
  },
  'session.rolledBack'(builder, event) {
    const cut = builder.turnStart.get(event.turnId);
    if (cut === undefined) return;
    builder.messages = builder.messages.filter((message) => message.seq < cut);
    for (const [id, owner] of builder.toolOwner) {
      if (!builder.messages.includes(owner)) builder.toolOwner.delete(id);
    }
    builder.current.clear();
    for (const [turnId, seq] of builder.turnStart) if (seq >= cut) builder.turnStart.delete(turnId);
  },
  'attention.answered': (builder, event) => settleAttention(builder, event.requestId, event.outcome),
  'attention.expired': (builder, event) => settleAttention(builder, event.requestId, { type: 'cancelled' }),
};

/**
 * `raw`, `state`, `commands`, `session.info` and `rate_limit` are deliberately
 * absent: they are not part of the conversation. They stay in the event log.
 */
const AGENT: Handlers<AgentEvent> = {
  'turn.started'(builder, _event, where) {
    if (!where.agentId) closeMainMessage(builder);
  },
  'text.delta': (builder, event, where) => appendText(assistantFor(builder, where), 'text', event.text),
  'thinking.delta': (builder, event, where) =>
    appendText(assistantFor(builder, where), 'thinking', event.text),

  'tool.call'(builder, event, where) {
    const message = assistantFor(builder, where);
    const existing = findToolBlock(builder, event.id);
    if (existing) {
      existing.input = event.input ?? existing.input;
      existing.title = event.title ?? existing.title;
      existing.kind = event.kind ?? existing.kind;
      existing.locations = event.locations ?? existing.locations;
      return;
    }
    message.blocks.push({
      type: 'tool_call',
      id: event.id,
      name: event.name,
      input: event.input,
      title: event.title,
      kind: event.kind,
      locations: event.locations,
      status: 'in_progress',
    });
    builder.toolOwner.set(event.id, message);
  },

  'tool.progress'(builder, event, where) {
    const block = findToolBlock(builder, event.id);
    if (block) {
      block.output = (block.output ?? '') + event.output;
      return;
    }
    // Progress before the call: keep it, as a call that is still running.
    const message = assistantFor(builder, where);
    message.blocks.push({
      type: 'tool_call',
      id: event.id,
      name: event.id,
      status: 'in_progress',
      output: event.output,
    });
    builder.toolOwner.set(event.id, message);
  },

  'tool.result'(builder, event, where) {
    const block = findToolBlock(builder, event.id);
    if (block) {
      block.status = event.status;
      block.result = event.result;
      block.title = event.title ?? block.title;
      block.name = event.name ?? block.name;
      block.input = event.input ?? block.input;
      block.kind = event.kind ?? block.kind;
      block.locations = event.locations ?? block.locations;
      return;
    }
    // A result with no call — never drop it. Prefer the name the adapter
    // supplied, then a human title, and only fall back to the raw id.
    assistantFor(builder, where).blocks.push({
      type: 'tool_call',
      id: event.id,
      name: event.name ?? event.title ?? event.id,
      input: event.input,
      status: event.status,
      result: event.result,
      kind: event.kind,
      locations: event.locations,
    });
  },

  diff(builder, event, where) {
    const block: Block = {
      type: 'diff',
      path: event.path,
      ...(event.toolId ? { toolId: event.toolId } : {}),
      ...(event.change ? { change: event.change } : {}),
      ...(event.unified ? { unified: event.unified } : {}),
    };
    assistantFor(builder, where).blocks.push(block);
  },

  'subagent.started'(builder, event, where) {
    // The lifetime block lives in the MAIN thread, where the spawning call is.
    const parent = assistantFor(builder, { ...where, agentId: undefined });
    parent.blocks.push({
      type: 'subagent',
      agentId: event.agentId,
      ...(event.parentToolId ? { parentToolId: event.parentToolId } : {}),
      ...(event.title ? { title: event.title } : {}),
      status: 'running',
    });
  },

  'task.started'(builder, event, where) {
    // A task belongs to the thread it was started in: its own message when a subagent started it.
    assistantFor(builder, where).blocks.push({
      type: 'task',
      taskId: event.taskId,
      ...(event.title ? { title: event.title } : {}),
      ...(event.kind ? { kind: event.kind } : {}),
      status: 'running',
    });
  },

  'task.updated'(builder, event) {
    const block = findTaskBlock(builder, event.taskId);
    if (!block) return;
    if (event.title) block.title = event.title;
    if (event.output !== undefined) block.output = (block.output ?? '') + event.output;
  },

  'task.finished'(builder, event) {
    const block = findTaskBlock(builder, event.taskId);
    if (block) block.status = event.status;
  },

  'subagent.finished'(builder, event) {
    for (const message of builder.messages) {
      for (const block of message.blocks) {
        if (block.type === 'subagent' && block.agentId === event.agentId) block.status = event.status;
      }
    }
  },

  'permission.request'(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'attention',
      requestId: event.request.id,
      kind: event.request.kind,
      title: event.request.title,
      detail: event.request.detail,
      options: event.request.options,
      questions: event.request.questions,
      at: event.request.createdAt,
    });
  },

  plan(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'plan',
      title: event.title,
      steps: event.steps.map((step) => ({ title: step.title, status: step.status })),
    });
  },

  compaction(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'compaction',
      status: event.status,
      ...(event.tokensBefore !== undefined ? { tokensBefore: event.tokensBefore } : {}),
      ...(event.tokensAfter !== undefined ? { tokensAfter: event.tokensAfter } : {}),
    });
  },

  notice(builder, event, where) {
    assistantFor(builder, where).blocks.push({ type: 'notice', level: event.level, message: event.message });
  },

  retry(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'retry',
      attempt: event.attempt,
      reason: event.reason,
      willRetry: event.willRetry,
    });
  },

  usage(builder, event, where) {
    const { type: _type, ...usage } = event;
    mergeUsage(assistantFor(builder, where), usage);
  },

  'turn.completed'(builder, event, where) {
    if (event.usage) mergeUsage(assistantFor(builder, where), { ...event.usage });
    if (!where.agentId) closeMainMessage(builder);
  },

  error(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'error',
      message: event.message,
      code: event.code,
      ...(event.failureClass ? { failureClass: event.failureClass } : {}),
    });
  },

  'session.started'(builder, event) {
    // What the harness says it is actually on beats what was requested.
    if (!event.model) return;
    builder.model = event.model;
    const main = builder.current.get(undefined);
    if (main) main.model = event.model;
  },
};

export function applyItem(builder: Builder, item: StreamItem): void {
  const where: Where = {
    seq: item.seq,
    at: item.at,
    sessionId: item.sessionId ?? '',
    ...(item.stream === 'agent' && item.turnId ? { turnId: item.turnId } : {}),
    ...(item.stream === 'agent' && 'agentId' in item.event && item.event.agentId
      ? { agentId: item.event.agentId }
      : {}),
  };
  // The cast is the table's one seam: TypeScript cannot correlate a runtime key
  // with the handler that takes that key's event type.
  const table = (item.stream === 'runtime' ? RUNTIME : AGENT) as Record<
    string,
    ((b: Builder, e: unknown, w: Where) => void) | undefined
  >;
  table[item.event.type]?.(builder, item.event, where);
}

export function project(items: readonly StreamItem[], opts: MessageOpts = {}): Message[] {
  const builder = newBuilder();
  for (const item of items) {
    if (opts.afterSeq !== undefined && item.seq <= opts.afterSeq) continue;
    applyItem(builder, item);
  }
  return select(builder.messages, opts);
}

function select(messages: Message[], opts: MessageOpts): Message[] {
  let out = messages;
  if (opts.roles && opts.roles.length > 0) {
    const want = new Set(opts.roles);
    out = out.filter((m) => want.has(m.role));
  }
  if (opts.limit !== undefined && opts.limit >= 0 && out.length > opts.limit) {
    out = out.slice(out.length - opts.limit);
  }
  return out;
}

export function createProjector(): {
  builder: Builder;
  apply(item: StreamItem): void;
  messages(opts?: MessageOpts): Message[];
} {
  const builder = newBuilder();
  return {
    builder,
    apply: (item) => applyItem(builder, item),
    messages: (opts = {}) => select(builder.messages, opts),
  };
}

/** Concatenated assistant text — what `runOnce` and the CLI print. The main agent only. */
export function assistantText(messages: readonly Message[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || message.agentId) continue;
    for (const block of message.blocks) {
      if (block.type === 'text' && block.text.trim()) parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

/** A markdown rendering, for `sessions.export(id, 'markdown')`. */
export function toMarkdown(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    lines.push(`## ${message.role}${message.agentId ? ` (subagent ${message.agentId})` : ''}`);
    for (const block of message.blocks) {
      switch (block.type) {
        case 'text':
          lines.push('', block.text);
          break;
        case 'thinking':
          lines.push('', '<details><summary>thinking</summary>', '', block.text, '', '</details>');
          break;
        case 'tool_call':
          lines.push('', `**tool** \`${block.name}\` — ${block.status}`);
          if (block.input !== undefined) {
            lines.push('', '```json', JSON.stringify(block.input, null, 2), '```');
          }
          if (block.output) lines.push('', '```', block.output, '```');
          if (block.result !== undefined) {
            lines.push('', '```json', JSON.stringify(block.result, null, 2), '```');
          }
          break;
        case 'diff':
          lines.push('', `**diff** ${block.change ?? 'edit'} \`${block.path}\``);
          if (block.unified) lines.push('', '```diff', block.unified, '```');
          break;
        case 'task':
          lines.push('', `**task** ${block.title ?? block.taskId} — ${block.status}`);
          if (block.output) lines.push('', '```', block.output, '```');
          break;
        case 'subagent':
          lines.push('', `**subagent** ${block.title ?? block.agentId} — ${block.status}`);
          break;
        case 'attention':
          lines.push('', `**attention** (${block.kind}) — ${block.title}`);
          if (block.outcome) lines.push('', `→ ${JSON.stringify(block.outcome)}`);
          break;
        case 'plan':
          lines.push('', `**plan**: ${block.title ?? ''}`);
          for (const step of block.steps) lines.push(`- [${step.status ?? 'pending'}] ${step.title}`);
          break;
        case 'compaction':
          lines.push('', `_compaction: ${block.status}_`);
          break;
        case 'notice':
          lines.push('', `_${block.level}: ${block.message}_`);
          break;
        case 'retry':
          lines.push('', `_retry ${block.attempt}: ${block.reason}${block.willRetry ? '' : ' (final)'}_`);
          break;
        case 'usage':
          lines.push('', `_usage: ${JSON.stringify(block)}_`);
          break;
        case 'error':
          lines.push('', `**error**: ${block.message}`);
          break;
      }
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

export type { Builder as TranscriptBuilder };
