/**
 * The client-side **live fold**.
 *
 * `messages()` is authoritative: the server already ran core's projector and
 * handed back a settled transcript, so the browser never re-derives history.
 * This module only folds the events that arrive *while the user is watching* —
 * text deltas, tool status changes, attention settlements — onto a working copy
 * of that transcript.
 *
 * Two properties make it safe:
 *
 *   - it is **boundary-guarded**. The hook seeds a folder from `messages()` and
 *     records a `seq` watermark; events at or below the watermark were already
 *     folded into the seed and are dropped. Only strictly newer events apply, so
 *     a reconnect or a re-render cannot double-apply a delta.
 *   - a re-sync (`messages()` again, at every turn boundary) replaces the whole
 *     working copy, so any drift — a dropped `stream.lagged`, a rollback, a
 *     reconnect — is corrected at the next boundary rather than accumulating.
 *
 * It deliberately mirrors core's projector for the handful of event types a
 * transcript shows, because the browser may not import core (PLAN §5 boundary).
 * Event types core leaves out of the thread (`state`, `commands`, `raw`,
 * `rate_limit`, `session.info`) are left out here too.
 */
import type { Block, Message, MessageRole, StreamItem } from '../../shared/api.ts';

type AgentItem = Extract<StreamItem, { stream: 'agent' }>;
type AgentEvent = AgentItem['event'];
type RuntimeEvent = Extract<StreamItem, { stream: 'runtime' }>['event'];

interface Where {
  seq: number;
  at: number;
  sessionId: string;
  turnId?: string;
  agentId?: string;
}

type AnyBlock = Block | { type: string; [key: string]: unknown };

function cloneMessage(message: Message): Message {
  return { ...message, blocks: message.blocks.map((block) => ({ ...block })) };
}

export interface Folder {
  /** The current working transcript. A fresh array each call, so React re-renders. */
  messages(): Message[];
  /** Fold one stream item. Items at or below the seed watermark must not be passed. */
  apply(item: StreamItem): void;
}

export function createFolder(seed: readonly Message[]): Folder {
  let messages: Message[] = seed.map(cloneMessage);
  /** turnId|agentId → index into `messages` for the currently-open author. */
  const open = new Map<string, number>();
  let model: string | undefined;

  const authorKey = (turnId?: string, agentId?: string): string => `${turnId ?? ''}|${agentId ?? ''}`;

  function push(where: Where, role: MessageRole): Message {
    const message: Message = {
      id: `msg_${where.seq}`,
      sessionId: where.sessionId,
      seq: where.seq,
      at: where.at,
      role,
      blocks: [],
    };
    if (where.turnId !== undefined) message.turnId = where.turnId;
    if (where.agentId !== undefined) message.agentId = where.agentId;
    messages.push(message);
    return message;
  }

  /**
   * A message created by an event after our watermark is either new (make one)
   * or the continuation of a message our seed already contains — in which case
   * the seed's trailing assistant message for this turn/agent is adopted so
   * deltas extend it instead of spawning a duplicate.
   */
  function findAdoptable(where: Where): number | null {
    const index = messages.length - 1;
    if (index < 0) return null;
    const candidate = messages[index];
    if (candidate === undefined || candidate.role !== 'assistant') return null;
    if (candidate.turnId !== where.turnId) return null;
    if (candidate.agentId !== where.agentId) return null;
    return index;
  }

  function assistantFor(where: Where): Message {
    const key = authorKey(where.turnId, where.agentId);
    const known = open.get(key);
    if (known !== undefined) {
      const message = messages[known];
      if (message !== undefined) return message;
    }
    const adopted = findAdoptable(where);
    if (adopted !== null) {
      open.set(key, adopted);
      return messages[adopted] as Message;
    }
    const created = push(where, 'assistant');
    if (model !== undefined && where.agentId === undefined) created.model = model;
    open.set(key, messages.length - 1);
    return created;
  }

  function closeMain(turnId?: string): void {
    open.delete(authorKey(turnId, undefined));
  }

  function appendText(message: Message, kind: 'text' | 'thinking', text: string): void {
    const last = message.blocks[message.blocks.length - 1] as AnyBlock | undefined;
    if (last !== undefined && last.type === kind && typeof last['text'] === 'string') {
      last['text'] += text;
      return;
    }
    message.blocks.push(kind === 'text' ? { type: 'text', text } : { type: 'thinking', text });
  }

  function findToolBlock(id: string): Extract<Block, { type: 'tool_call' }> | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message === undefined) continue;
      const block = message.blocks.find(
        (candidate): candidate is Extract<Block, { type: 'tool_call' }> =>
          candidate.type === 'tool_call' && candidate.id === id,
      );
      if (block !== undefined) return block;
    }
    return undefined;
  }

  function findTaskBlock(taskId: string): Extract<Block, { type: 'task' }> | undefined {
    for (const message of messages) {
      const block = message.blocks.find(
        (candidate): candidate is Extract<Block, { type: 'task' }> =>
          candidate.type === 'task' && candidate.taskId === taskId,
      );
      if (block !== undefined) return block;
    }
    return undefined;
  }

  function settleAttention(requestId: string, outcome: unknown): void {
    for (const message of messages) {
      for (const block of message.blocks) {
        if (block.type === 'attention' && block.requestId === requestId) {
          block.outcome = outcome as typeof block.outcome;
        }
      }
    }
  }

  function mergeUsage(message: Message, usage: Record<string, unknown>): void {
    const last = message.blocks[message.blocks.length - 1] as AnyBlock | undefined;
    if (last !== undefined && last.type === 'usage') {
      Object.assign(last, usage);
      return;
    }
    message.blocks.push({ type: 'usage', ...usage } as Block);
  }

  function applyRuntime(event: RuntimeEvent, where: Where): void {
    switch (event.type) {
      case 'prompt.submitted': {
        const message = push({ ...where, turnId: event.turnId, agentId: undefined }, 'user');
        message.blocks.push({ type: 'text', text: event.text });
        open.clear();
        model = event.model;
        return;
      }
      case 'steer.sent': {
        const message = push({ ...where, turnId: event.turnId, agentId: undefined }, 'user');
        message.blocks.push({ type: 'text', text: event.text });
        closeMain(event.turnId);
        return;
      }
      case 'attention.answered':
        settleAttention(event.requestId, event.outcome);
        return;
      case 'attention.expired':
        settleAttention(event.requestId, { type: 'cancelled' });
        return;
      // Every other runtime event is session bookkeeping, not conversation.
      default:
        return;
    }
  }

  function applyAgent(event: AgentEvent, where: Where): void {
    switch (event.type) {
      case 'session.started': {
        if (event.model === undefined) return;
        model = event.model;
        const mainIndex = open.get(authorKey(where.turnId, undefined));
        if (mainIndex !== undefined) {
          const main = messages[mainIndex];
          if (main !== undefined) main.model = event.model;
        }
        return;
      }
      case 'turn.started':
        if (where.agentId === undefined) closeMain(where.turnId);
        return;
      case 'text.delta':
        appendText(assistantFor(where), 'text', event.text);
        return;
      case 'thinking.delta':
        appendText(assistantFor(where), 'thinking', event.text);
        return;
      case 'tool.call': {
        const existing = findToolBlock(event.id);
        if (existing !== undefined) {
          if (event.input !== undefined) existing.input = event.input;
          if (event.title !== undefined) existing.title = event.title;
          if (event.kind !== undefined) existing.kind = event.kind;
          if (event.locations !== undefined) existing.locations = event.locations;
          return;
        }
        assistantFor(where).blocks.push({
          type: 'tool_call',
          id: event.id,
          name: event.name,
          status: 'in_progress',
          ...(event.input !== undefined ? { input: event.input } : {}),
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
          ...(event.locations !== undefined ? { locations: event.locations } : {}),
        });
        return;
      }
      case 'tool.progress': {
        const block = findToolBlock(event.id);
        if (block !== undefined) {
          block.output = (block.output ?? '') + event.output;
          return;
        }
        assistantFor(where).blocks.push({
          type: 'tool_call',
          id: event.id,
          name: event.id,
          status: 'in_progress',
          output: event.output,
        });
        return;
      }
      case 'tool.result': {
        const block = findToolBlock(event.id);
        if (block !== undefined) {
          block.status = event.status;
          if (event.result !== undefined) block.result = event.result;
          if (event.title !== undefined) block.title = event.title;
          if (event.name !== undefined) block.name = event.name;
          if (event.input !== undefined) block.input = event.input;
          if (event.kind !== undefined) block.kind = event.kind;
          if (event.locations !== undefined) block.locations = event.locations;
          return;
        }
        assistantFor(where).blocks.push({
          type: 'tool_call',
          id: event.id,
          name: event.name ?? event.title ?? event.id,
          status: event.status,
          ...(event.input !== undefined ? { input: event.input } : {}),
          ...(event.result !== undefined ? { result: event.result } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
          ...(event.locations !== undefined ? { locations: event.locations } : {}),
        });
        return;
      }
      case 'diff':
        assistantFor(where).blocks.push({
          type: 'diff',
          path: event.path,
          ...(event.toolId !== undefined ? { toolId: event.toolId } : {}),
          ...(event.change !== undefined ? { change: event.change } : {}),
          ...(event.unified !== undefined ? { unified: event.unified } : {}),
        });
        return;
      case 'subagent.started':
        assistantFor({ ...where, agentId: undefined }).blocks.push({
          type: 'subagent',
          agentId: event.agentId,
          status: 'running',
          ...(event.parentToolId !== undefined ? { parentToolId: event.parentToolId } : {}),
          ...(event.title !== undefined ? { title: event.title } : {}),
        });
        return;
      case 'subagent.finished':
        for (const message of messages) {
          for (const block of message.blocks) {
            if (block.type === 'subagent' && block.agentId === event.agentId) block.status = event.status;
          }
        }
        return;
      case 'task.started':
        assistantFor(where).blocks.push({
          type: 'task',
          taskId: event.taskId,
          status: 'running',
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
        });
        return;
      case 'task.updated': {
        const block = findTaskBlock(event.taskId);
        if (block === undefined) return;
        if (event.title !== undefined) block.title = event.title;
        if (event.output !== undefined) block.output = (block.output ?? '') + event.output;
        return;
      }
      case 'task.finished': {
        const block = findTaskBlock(event.taskId);
        if (block !== undefined) block.status = event.status;
        return;
      }
      case 'plan':
        assistantFor(where).blocks.push({
          type: 'plan',
          steps: event.steps.map((step) => ({
            title: step.title,
            ...(step.status !== undefined ? { status: step.status } : {}),
          })),
          ...(event.title !== undefined ? { title: event.title } : {}),
        });
        return;
      case 'compaction':
        assistantFor(where).blocks.push({
          type: 'compaction',
          status: event.status,
          ...(event.tokensBefore !== undefined ? { tokensBefore: event.tokensBefore } : {}),
          ...(event.tokensAfter !== undefined ? { tokensAfter: event.tokensAfter } : {}),
        });
        return;
      case 'notice':
        assistantFor(where).blocks.push({ type: 'notice', level: event.level, message: event.message });
        return;
      case 'retry':
        assistantFor(where).blocks.push({
          type: 'retry',
          attempt: event.attempt,
          reason: event.reason,
          willRetry: event.willRetry,
        });
        return;
      case 'permission.request':
        assistantFor(where).blocks.push({
          type: 'attention',
          requestId: event.request.id,
          kind: event.request.kind,
          title: event.request.title,
          at: event.request.createdAt,
          ...(event.request.detail !== undefined ? { detail: event.request.detail } : {}),
          ...(event.request.options !== undefined ? { options: event.request.options } : {}),
          ...(event.request.questions !== undefined ? { questions: event.request.questions } : {}),
        });
        return;
      case 'usage': {
        const { type: _type, ...usage } = event;
        mergeUsage(assistantFor(where), usage as Record<string, unknown>);
        return;
      }
      case 'turn.completed': {
        if (event.usage !== undefined) mergeUsage(assistantFor(where), { ...event.usage });
        if (where.agentId === undefined) closeMain(where.turnId);
        return;
      }
      case 'error':
        assistantFor(where).blocks.push({
          type: 'error',
          message: event.message,
          ...(event.code !== undefined ? { code: event.code } : {}),
          ...(event.failureClass !== undefined ? { failureClass: event.failureClass } : {}),
        });
        return;
      default:
        // `raw`, `state`, `commands`, `config`, `suggestions`, `rate_limit`,
        // `session.info`: not part of the conversation.
        return;
    }
  }

  function whereFor(item: StreamItem): Where {
    const agentId =
      item.stream === 'agent' && 'agentId' in item.event && typeof item.event.agentId === 'string'
        ? item.event.agentId
        : undefined;
    return {
      seq: item.seq,
      at: item.at,
      sessionId: item.sessionId ?? '',
      ...(item.stream === 'agent' && item.turnId !== undefined ? { turnId: item.turnId } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    };
  }

  return {
    messages: () => messages.slice(),
    apply(item: StreamItem): void {
      const where = whereFor(item);
      if (item.stream === 'runtime') applyRuntime(item.event, where);
      else applyAgent(item.event, where);
    },
  };
}

/** The highest `seq` a transcript has folded, used as the live-fold watermark. */
export function maxMessageSeq(messages: readonly Message[]): number {
  let max = 0;
  for (const message of messages) if (message.seq > max) max = message.seq;
  return max;
}
