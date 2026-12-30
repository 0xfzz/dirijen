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

import {
  type AttentionOutcome,
  assertNever,
  type Block,
  finalizeToolBlockActivity,
  foldDiffIntoToolBlock,
  type Message,
  type MessageOpts,
  type MessageRole,
  mergeToolCallBlock,
  type StreamItem,
  type Usage,
} from '@dirijen/protocol';

type Where = { seq: number; at: number; sessionId: string; turnId?: string; agentId?: string };
type AgentEvent = Exclude<StreamItem, { stream: 'runtime' }>['event'];
type RuntimeEvent = Extract<StreamItem, { stream: 'runtime' }>['event'];

type TaskBlock = Extract<Block, { type: 'task' }>;
type SubagentBlock = Extract<Block, { type: 'subagent' }>;
type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;

interface OwnedBlock<B extends Block> {
  owner: Message;
  block: B;
}

interface Builder {
  messages: Message[];
  /**
   * The assistant message currently receiving deltas, per author: the main agent
   * is keyed by `undefined`, each subagent by its `agentId`.
   */
  current: Map<string | undefined, Message>;
  /** Indexed open/completed blocks by id so updates stay O(1) across long threads. */
  toolIndex: Map<string, OwnedBlock<ToolCallBlock>>;
  taskIndex: Map<string, OwnedBlock<TaskBlock>[]>;
  subagentIndex: Map<string, OwnedBlock<SubagentBlock>>;
  /** The model for the current turn: requested on `prompt.submitted`, then overridden by what the harness REPORTS. */
  model: string | undefined;
  /** Where each core turn began, so a rollback can cut the projection there. */
  turnStart: Map<string, number>;
}

function newBuilder(): Builder {
  return {
    messages: [],
    current: new Map(),
    toolIndex: new Map(),
    taskIndex: new Map(),
    subagentIndex: new Map(),
    model: undefined,
    turnStart: new Map(),
  };
}

function resetBuilder(builder: Builder): void {
  builder.messages = [];
  builder.current.clear();
  builder.toolIndex.clear();
  builder.taskIndex.clear();
  builder.subagentIndex.clear();
  builder.model = undefined;
  builder.turnStart.clear();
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
function mergeUsage(message: Message, usage: Usage): void {
  const last = message.blocks[message.blocks.length - 1];
  if (last && last.type === 'usage') {
    Object.assign(last, usage);
    return;
  }
  message.blocks.push({ type: 'usage', ...usage });
}

type CompactionBlock = Extract<Block, { type: 'compaction' }>;

/**
 * The compaction still waiting for its outcome — the newest compaction block, and
 * only while it is `started`.
 *
 * A compaction is ONE story with a beginning and an end: rendering `started` and
 * `completed` as two dividers ("Compacting context" then "Context compacted")
 * reads as two separate events, and leaves a stale "compacting" line behind
 * whenever a harness omits the closing frame. Folding keeps the last block the
 * latest news.
 */
function openCompaction(b: Builder): { message: Message; block: CompactionBlock } | undefined {
  for (let index = b.messages.length - 1; index >= 0; index -= 1) {
    const message = b.messages[index];
    const blocks = message?.blocks ?? [];
    for (let at = blocks.length - 1; at >= 0; at -= 1) {
      const block = blocks[at];
      if (block?.type === 'compaction') {
        return block.status === 'started' && message !== undefined ? { message, block } : undefined;
      }
    }
  }
  return undefined;
}

type EventHandler<E extends { type: string }, T extends E['type']> = (
  builder: Builder,
  event: Extract<E, { type: T }>,
  where: Where,
) => void;

/** Sentinel for event types deliberately absent from the thread. */
const IGNORE_EVENT = (): void => {};

/**
 * A required handler per event type (Strategy). Every variant must either have
 * a handler or be listed explicitly with `IGNORE_EVENT`, so a new protocol
 * event fails typecheck instead of being silently dropped.
 */
type Handlers<E extends { type: string }> = {
  [T in E['type']]: EventHandler<E, T> | typeof IGNORE_EVENT;
};

/** Set the outcome on every attention block raised for `requestId`. */
function settleAttention(builder: Builder, requestId: string, outcome: AttentionOutcome): void {
  for (const message of builder.messages) {
    for (const block of message.blocks) {
      if (block.type === 'attention' && block.requestId === requestId) {
        block.outcome = outcome;
      }
    }
  }
}

function pruneIndexFrom<B extends Block>(index: Map<string, OwnedBlock<B>>, cutSeq: number): void {
  for (const [id, entry] of index) {
    if (entry.owner.seq >= cutSeq) index.delete(id);
  }
}

function pruneTaskIndexFrom(index: Map<string, OwnedBlock<TaskBlock>[]>, cutSeq: number): void {
  for (const [id, entries] of index) {
    const kept = entries.filter((entry) => entry.owner.seq < cutSeq);
    if (kept.length === 0) index.delete(id);
    else if (kept.length !== entries.length) index.set(id, kept);
  }
}

/**
 * Session bookkeeping does not appear in the thread, so most runtime events
 * are explicitly ignored rather than omitted from the exhaustive table.
 */
const RUNTIME: Handlers<RuntimeEvent> = {
  // A new lifecycle or deletion clears any prior messages under this sessionId
  // so legacy logs with reused ids can never bleed into a newer session.
  'session.created': (builder) => resetBuilder(builder),
  'session.deleted': (builder) => resetBuilder(builder),
  'prompt.submitted'(builder, event, where) {
    builder.turnStart.set(event.turnId, where.seq);
    const { agentId: _cleared, ...whereWithoutAgent } = where;
    const message = startMessage(builder, { ...whereWithoutAgent, turnId: event.turnId }, 'user');
    message.blocks.push({ type: 'text', text: event.text });
    // The next agent activity opens a fresh assistant message.
    builder.current.clear();
    builder.model = event.model;
  },
  // It never reached the agent, so it is a notice and not a user message.
  'prompt.dropped'(builder, event, where) {
    const message = startMessage(builder, where, 'system');
    const notice = `Queued prompt was not run (${event.reason}):\n${event.text}`;
    message.blocks.push({ type: 'notice', level: 'warning', message: notice });
  },
  'steer.sent'(builder, event, where) {
    const { agentId: _cleared, ...whereWithoutAgent } = where;
    const message = startMessage(builder, { ...whereWithoutAgent, turnId: event.turnId }, 'user');
    message.blocks.push({ type: 'text', text: event.text });
    closeMainMessage(builder);
  },
  'session.rolledBack'(builder, event) {
    const cut = builder.turnStart.get(event.turnId);
    if (cut === undefined) return;
    builder.messages = builder.messages.filter((message) => message.seq < cut);
    pruneIndexFrom(builder.toolIndex, cut);
    pruneTaskIndexFrom(builder.taskIndex, cut);
    pruneIndexFrom(builder.subagentIndex, cut);
    builder.current.clear();
    for (const [turnId, seq] of builder.turnStart) if (seq >= cut) builder.turnStart.delete(turnId);
  },
  'attention.answered': (builder, event) => settleAttention(builder, event.requestId, event.outcome),
  'attention.expired': (builder, event) => settleAttention(builder, event.requestId, { type: 'cancelled' }),
  'recall.applied': (builder, event) => {
    for (let index = builder.messages.length - 1; index >= 0; index -= 1) {
      const message = builder.messages[index];
      if (message?.role !== 'user' || message.turnId !== event.turnId) continue;
      message.recall = {
        query: event.query,
        scope: event.scope,
        references: event.references,
        latencyMs: event.latencyMs,
        redactionCount: event.redactionCount,
      };
      return;
    }
  },
  'session.state': IGNORE_EVENT,
  'session.closed': IGNORE_EVENT,
  'prompt.queued': IGNORE_EVENT,
  'session.model': IGNORE_EVENT,
  'session.mode': IGNORE_EVENT,
  'session.effort': IGNORE_EVENT,
  'session.commands': IGNORE_EVENT,
  'session.mcpServers': IGNORE_EVENT,
  'session.config': IGNORE_EVENT,
  'stream.lagged': IGNORE_EVENT,
  'adapter.registered': IGNORE_EVENT,
  'adapter.unregistered': IGNORE_EVENT,
  'adapter.probed': IGNORE_EVENT,
  'recall.skipped': IGNORE_EVENT,
};

/**
 * `raw`, `state`, `commands`, `session.info` and `quota` are deliberately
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
    const existing = builder.toolIndex.get(event.id)?.block;
    if (existing) {
      mergeToolCallBlock(existing, {
        ...(event.name !== '' ? { name: event.name } : {}),
        input: event.input,
        title: event.title,
        kind: event.kind,
        locations: event.locations,
        activity: event.activity,
      });
      return;
    }
    const owner = assistantFor(builder, where);
    const block: ToolCallBlock = {
      type: 'tool_call',
      id: event.id,
      name: event.name,
      input: event.input,
      ...(event.title !== undefined ? { title: event.title } : {}),
      ...(event.kind !== undefined ? { kind: event.kind } : {}),
      ...(event.locations !== undefined ? { locations: event.locations } : {}),
      status: 'in_progress',
    };
    mergeToolCallBlock(block, { activity: event.activity });
    owner.blocks.push(block);
    builder.toolIndex.set(event.id, { owner, block });
  },

  'tool.progress'(builder, event, where) {
    const existing = builder.toolIndex.get(event.id)?.block;
    if (existing) {
      existing.output = (existing.output ?? '') + event.output;
      existing.activity = finalizeToolBlockActivity(existing);
      return;
    }
    // Progress before the call: keep it, as a call that is still running.
    const owner = assistantFor(builder, where);
    const block: ToolCallBlock = {
      type: 'tool_call',
      id: event.id,
      name: event.id,
      status: 'in_progress',
      output: event.output,
    };
    block.activity = finalizeToolBlockActivity(block);
    owner.blocks.push(block);
    builder.toolIndex.set(event.id, { owner, block });
  },

  'tool.result'(builder, event, where) {
    const existing = builder.toolIndex.get(event.id)?.block;
    if (existing) {
      mergeToolCallBlock(existing, {
        name: event.name,
        input: event.input,
        title: event.title,
        kind: event.kind,
        locations: event.locations,
        activity: event.activity,
        status: event.status,
        result: event.result,
      });
      return;
    }
    // A result with no call — never drop it. Prefer the name the adapter
    // supplied, then a human title, and only fall back to the raw id.
    const owner = assistantFor(builder, where);
    const block: ToolCallBlock = {
      type: 'tool_call',
      id: event.id,
      name: event.name ?? event.title ?? event.id,
      ...(event.title !== undefined && event.title !== '' ? { title: event.title } : {}),
      input: event.input,
      status: event.status,
      result: event.result,
      ...(event.kind !== undefined ? { kind: event.kind } : {}),
      ...(event.locations !== undefined ? { locations: event.locations } : {}),
    };
    mergeToolCallBlock(block, { activity: event.activity });
    owner.blocks.push(block);
    builder.toolIndex.set(event.id, { owner, block });
  },

  diff(builder, event, where) {
    if (event.toolId !== undefined) {
      const owned = builder.toolIndex.get(event.toolId);
      if (owned !== undefined) {
        foldDiffIntoToolBlock(owned.block, event);
        return;
      }
    }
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
    // A harness may announce the same child more than once (a `created` frame
    // and a `running` one, say). That is one lifetime, not two blocks: fold
    // the repeat into the block it already opened instead of orphaning it.
    const existing = builder.subagentIndex.get(event.agentId)?.block;
    if (existing) {
      if (event.title) existing.title = event.title;
      if (event.parentToolId) existing.parentToolId = event.parentToolId;
      existing.status = 'running';
      return;
    }
    // The lifetime block lives in the MAIN thread, where the spawning call is.
    const { agentId: _cleared, ...whereWithoutAgent } = where;
    const parent = assistantFor(builder, whereWithoutAgent);
    const block: SubagentBlock = {
      type: 'subagent',
      agentId: event.agentId,
      ...(event.parentToolId ? { parentToolId: event.parentToolId } : {}),
      ...(event.title ? { title: event.title } : {}),
      status: 'running',
    };
    parent.blocks.push(block);
    builder.subagentIndex.set(event.agentId, { owner: parent, block });
  },

  'task.started'(builder, event, where) {
    // A task belongs to the thread it was started in: its own message when a subagent started it.
    const owner = assistantFor(builder, where);
    const block: TaskBlock = {
      type: 'task',
      taskId: event.taskId,
      ...(event.title ? { title: event.title } : {}),
      ...(event.kind ? { kind: event.kind } : {}),
      status: 'running',
    };
    owner.blocks.push(block);
    const entries = builder.taskIndex.get(event.taskId);
    if (entries) entries.push({ owner, block });
    else builder.taskIndex.set(event.taskId, [{ owner, block }]);
  },

  'task.updated'(builder, event) {
    const entries = builder.taskIndex.get(event.taskId);
    const block =
      entries?.findLast((entry) => entry.block.status === 'running')?.block ?? entries?.at(-1)?.block;
    if (!block) return;
    if (event.title) block.title = event.title;
    if (event.output !== undefined) block.output = (block.output ?? '') + event.output;
  },

  'task.finished'(builder, event) {
    const entries = builder.taskIndex.get(event.taskId);
    if (!entries || entries.length === 0) return;
    // Close every still-running block with this taskId so duplicate starts
    // can never strand an earlier block at `running` while leaving earlier
    // already-finished turns with a reused id untouched.
    let closedRunning = false;
    for (const entry of entries) {
      if (entry.block.status === 'running') {
        entry.block.status = event.status;
        closedRunning = true;
      }
    }
    if (!closedRunning) {
      const last = entries[entries.length - 1];
      if (last) last.block.status = event.status;
    }
  },

  'subagent.finished'(builder, event) {
    const block = builder.subagentIndex.get(event.agentId)?.block;
    if (block) block.status = event.status;
  },

  'permission.request'(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'attention',
      requestId: event.request.id,
      kind: event.request.kind,
      title: event.request.title,
      ...(event.request.detail !== undefined ? { detail: event.request.detail } : {}),
      ...(event.request.options !== undefined ? { options: event.request.options } : {}),
      ...(event.request.questions !== undefined ? { questions: event.request.questions } : {}),
      at: event.request.createdAt,
    });
  },

  plan(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'plan',
      ...(event.title !== undefined ? { title: event.title } : {}),
      steps: event.steps.map((step) => ({
        title: step.title,
        ...(step.status !== undefined ? { status: step.status } : {}),
      })),
    });
  },

  compaction(builder, event, where) {
    // The outcome lands on the block the start opened.
    const started = event.status === 'started' ? undefined : openCompaction(builder);
    if (started !== undefined) {
      started.block.status = event.status;
      if (event.tokensBefore !== undefined) started.block.tokensBefore = event.tokensBefore;
      if (event.tokensAfter !== undefined) started.block.tokensAfter = event.tokensAfter;
      // A harness can report usage while the compaction is still in flight (its
      // summarization call). The outcome is the newest fact, so it must sit
      // AFTER blocks that arrived during the operation — otherwise a replay
      // reads that mid-compaction usage as a post-compaction reading.
      const at = started.message.blocks.indexOf(started.block);
      if (at >= 0 && at < started.message.blocks.length - 1) {
        started.message.blocks.splice(at, 1);
        started.message.blocks.push(started.block);
      }
      return;
    }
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
    if (event.usage) mergeUsage(assistantFor(builder, where), event.usage);
    if (!where.agentId) closeMainMessage(builder);
  },

  error(builder, event, where) {
    assistantFor(builder, where).blocks.push({
      type: 'error',
      message: event.message,
      ...(event.code !== undefined ? { code: event.code } : {}),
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

  // Deliberately not part of the conversation; they stay in the event log.
  commands: IGNORE_EVENT,
  'session.info': IGNORE_EVENT,
  config: IGNORE_EVENT,
  'mcp.servers': IGNORE_EVENT,
  suggestions: IGNORE_EVENT,
  state: IGNORE_EVENT,
  quota: IGNORE_EVENT,
  raw: IGNORE_EVENT,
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
  const handler = table[item.event.type];
  if (handler === undefined) {
    assertNever(item.event as never, 'unhandled transcript event');
  } else if (handler !== IGNORE_EVENT) {
    handler(builder, item.event, where);
  }
}

/**
 * An incremental projector: apply items as they arrive, read the projection
 * at any point. `messages()` hands out mutation-safe copies (messages and
 * blocks are shallow-copied), so a caller editing what it received can never
 * leak back into the projector — the same isolation a fresh `project()` gave.
 */
export interface Projector {
  apply(item: StreamItem): void;
  messages(opts?: MessageOpts): Message[];
  /** The `seq` of the most recently applied item, or 0 before any. */
  readonly lastSeq: number;
  reset(): void;
}

/**
 * Ensure every `tool_call` block in a message (such as a `nativeHistory` page)
 * carries a finalized canonical `ToolActivity` with linked `diff` blocks folded.
 */
export function finalizeMessageToolCalls(message: Message): Message {
  const hasToolOrDiff = message.blocks.some((b) => b.type === 'tool_call' || b.type === 'diff');
  if (!hasToolOrDiff) return message;
  const toolsById = new Map<string, ToolCallBlock>();
  const clonedBlocks: Block[] = message.blocks.map((block) => {
    if (block.type !== 'tool_call') return block;
    const copy: ToolCallBlock = { ...block, activity: finalizeToolBlockActivity(block) };
    toolsById.set(copy.id, copy);
    return copy;
  });
  const outBlocks: Block[] = [];
  for (const block of clonedBlocks) {
    if (block.type === 'diff' && block.toolId !== undefined) {
      const owner = toolsById.get(block.toolId);
      if (owner !== undefined) {
        foldDiffIntoToolBlock(owner, block);
        continue;
      }
    }
    outBlocks.push(block);
  }
  return { ...message, blocks: outBlocks };
}

export function createProjector(): Projector {
  const builder = newBuilder();
  let lastSeq = 0;
  return {
    apply(item) {
      applyItem(builder, item);
      lastSeq = item.seq;
    },
    messages(opts: MessageOpts = {}) {
      const cloned = builder.messages.map((message) => ({
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === 'tool_call' && block.activity !== undefined
            ? { ...block, activity: { ...block.activity } }
            : { ...block },
        ),
      }));
      return select(cloned, opts);
    },
    get lastSeq() {
      return lastSeq;
    },
    reset() {
      resetBuilder(builder);
      lastSeq = 0;
    },
  };
}

export function project(items: readonly StreamItem[], opts: MessageOpts = {}): Message[] {
  const projector = createProjector();
  for (const item of items) {
    if (opts.beforeSeq !== undefined && item.seq >= opts.beforeSeq) continue;
    if (opts.afterSeq !== undefined && item.seq <= opts.afterSeq) continue;
    projector.apply(item);
  }
  return projector.messages(opts);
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
