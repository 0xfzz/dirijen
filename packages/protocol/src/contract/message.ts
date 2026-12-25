/**
 * The normalized transcript (PRD FR-9).
 *
 * A coding agent is a chat participant, so core owns the conversation — not the
 * UI. Every consumer would otherwise re-derive a thread from raw events and get
 * it subtly different.
 *
 * The transcript is a **projection** of the event stream, never a second source
 * of truth: it MUST be rebuildable from the persisted event log.
 */
import type { AttentionKind, AttentionOption, AttentionOutcome, Question } from './attention.ts';
import type { FailureClass, ToolKind, ToolLocation, ToolStatus, Usage } from './events.ts';
import type { CompactionStatus, FileChangeKind, NoticeLevel, TaskKind, TaskStatus } from './primitives.ts';
import type { MessageRecall } from './recall.ts';
import type { ToolActivity } from './tool.ts';

export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  /**
   * ONE tool call whose status moves `in_progress → ok`, not two unrelated
   * events. That is the difference between a readable thread and a dump.
   */
  | {
      type: 'tool_call';
      id: string;
      name: string;
      input?: unknown;
      status: 'pending' | 'in_progress' | ToolStatus;
      result?: unknown;
      title?: string;
      kind?: ToolKind;
      locations?: ToolLocation[];
      /** Canonical harness-neutral activity (media content is references only). */
      activity?: ToolActivity;
      /** Adapter hint: hide this internal/bookkeeping call from brief outlines. */
      briefHidden?: boolean;
      /** Streamed output for the call, in arrival order. */
      output?: string;
    }
  /** A file change made by a tool call (or, with no `toolId`, by the agent directly). */
  | {
      type: 'diff';
      toolId?: string;
      path: string;
      change?: FileChangeKind;
      unified?: string;
    }
  /** A subagent's lifetime, linked to the tool call that spawned it. Its own messages carry `agentId`. */
  | {
      type: 'subagent';
      agentId: string;
      parentToolId?: string;
      title?: string;
      status: TaskStatus;
    }
  /** A background task, with its output as it arrives. */
  | {
      type: 'task';
      taskId: string;
      title?: string;
      kind?: TaskKind;
      status: TaskStatus;
      output?: string;
    }
  | {
      type: 'compaction';
      status: CompactionStatus;
      tokensBefore?: number;
      tokensAfter?: number;
    }
  | { type: 'notice'; level: NoticeLevel; message: string }
  | { type: 'retry'; attempt: number; reason: string; willRetry: boolean }
  | {
      type: 'attention';
      requestId: string;
      kind: AttentionKind;
      title: string;
      detail?: string;
      options?: AttentionOption[];
      questions?: Question[];
      outcome?: AttentionOutcome;
      at: number;
    }
  | { type: 'plan'; title?: string; steps: Array<{ title: string; status?: string }> }
  | ({ type: 'usage' } & Usage)
  | { type: 'error'; message: string; code?: string; failureClass?: FailureClass };

export interface Message {
  id: string;
  sessionId: string;
  /** Event sequence this message was projected from — stable across replays. */
  seq: number;
  at: number;
  role: MessageRole;
  blocks: Block[];
  /** Links an attention message back to the request that paused the turn. */
  attentionId?: string;
  /**
   * Assistant messages: the model that produced it — what the harness reported,
   * else what was requested for that turn. Absent when neither is known.
   */
  model?: string;
  /** The core turn this message belongs to. Absent for messages outside a turn. */
  turnId?: string;
  /** Set on a subagent's messages, so they are kept apart from the main thread. */
  agentId?: string;
  /** Automatic-recall annotation replayed from `recall.applied` (not visible user prose). */
  recall?: MessageRecall;
}

export interface MessageOpts {
  limit?: number;
  /** Return only messages with `seq > after`. */
  afterSeq?: number;
  /** Return only messages with `seq < before` (page older turns). */
  beforeSeq?: number;
  roles?: MessageRole[];
}
