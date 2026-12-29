/**
 * DIRECT — exercises `packages/web/src/client/thread/fold.ts`
 * (`createFolder`, `mergeOlderMessages`, `maxMessageSeq`) over bounded stream
 * items and seed transcripts.
 *
 * State: `lastCase` selects one of 30 fold scenarios plus the injected
 * clock/id port scenario (`injected_ports`); `caseHolds` records the evaluated
 * result in the action; `ops` is an explored sequence (<=2) of fold operations
 * over a small event alphabet (prompt/steer/delta/tool/rollback/local append/
 * reconcile/discard).
 * Bounds: fixed sessions/turns/tool/request/task ids, literal transcripts for
 * overlap merging; `Date.now` pinned to 0 for default local echoes; injected
 * clock/id ports return fixed values in `injected_ports`; at most 2 explored
 * ops.
 * Properties: prompt/steer folds are idempotent by seq; deltas adopt the
 * trailing assistant message and coalesce by kind; tool call/progress/result
 * update or create blocks; attention answers/expiry settle matching blocks;
 * rollback cuts at turn start; session.created clears; local echoes reconcile
 * by clientRequestId or legacy text rules without dropping a different id;
 * discard removes only the local id; local seq exceeds prior max; usage merges
 * partial fields; cancelled turn usage is ignored; compaction outcome updates
 * and reorders its started block; repeated subagent starts fold; task updates
 * append output and finish; plan/notice/retry/error append; applyBatch equals
 * sequential apply; mergeOlderMessages keeps the genuinely older head using
 * latest corroborated exact/prefix anchors, returns core unchanged when a
 * newer native page is a suffix of core, and never drops core turns when no
 * anchor exists; maxMessageSeq tracks the highest seq. Explored-sequence
 * properties: message seqs strictly increase and ids are unique; applyBatch
 * equals sequential apply; duplicate authoritative runtime items (prompt/steer/
 * reconcile) are idempotent by seq (agent deltas rely on the SSE watermark
 * guard modeled in `session-history-sync.tla.ts`);
 * local append followed by reconcile or discard removes the local bubble;
 * rollback cuts the earlier turn and a rollback before a prompt keeps it;
 * mergeOlderMessages always returns `older.slice(0,k) + core`; discard is
 * idempotent and preserves authoritative messages.
 * Exclusions: React hooks, SSE watermark filtering, plugin thread-event
 * folders, visual rendering, attachment fingerprint edge cases beyond fixtures.
 */
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { createFolder, maxMessageSeq, mergeOlderMessages } from '../src/client/thread/fold.ts';

Date.now = () => 0;

type CaseId =
  | 'prompt_idempotent_by_seq'
  | 'steer_idempotent_by_seq'
  | 'delta_adopts_seed'
  | 'delta_creates_and_coalesces'
  | 'thinking_text_blocks'
  | 'tool_call_progress_result'
  | 'tool_result_without_call'
  | 'attention_answered'
  | 'attention_expired'
  | 'attention_unknown_noop'
  | 'rollback_cuts_turn'
  | 'session_created_clears'
  | 'local_echo_client_id'
  | 'local_echo_legacy_text'
  | 'discard_local'
  | 'local_seq_after_max'
  | 'usage_partial_merge'
  | 'turn_completed_cancelled_usage'
  | 'compaction_moves_after_usage'
  | 'compaction_failed_without_start'
  | 'subagent_repeat_folds'
  | 'task_lifecycle'
  | 'diff_and_misc_blocks'
  | 'batch_equals_sequential'
  | 'ignored_runtime_event'
  | 'merge_older_exact'
  | 'merge_older_prefix_corroborated'
  | 'merge_older_latest_corroborated'
  | 'merge_older_no_anchor'
  | 'merge_older_native_suffix'
  | 'injected_ports';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const userMsg = (seq: number, turnId: string, text: string): Message =>
  ({
    id: `m${seq}`,
    sessionId: 's1',
    seq,
    at: seq,
    role: 'user',
    turnId,
    blocks: [{ type: 'text', text }],
  }) as unknown as Message;

const assistantMsg = (seq: number, turnId: string, text: string): Message =>
  ({
    id: `m${seq}`,
    sessionId: 's1',
    seq,
    at: seq,
    role: 'assistant',
    turnId,
    blocks: [{ type: 'text', text }],
  }) as unknown as Message;

const runtime = (seq: number, event: unknown): StreamItem =>
  ({ stream: 'runtime', seq, at: seq, sessionId: 's1', event }) as unknown as StreamItem;

const agent = (seq: number, turnId: string, event: unknown): StreamItem =>
  ({
    stream: 'agent',
    seq,
    at: seq,
    sessionId: 's1',
    adapterId: 'a1',
    parentSessionId: null,
    turnId,
    event,
  }) as unknown as StreamItem;

const texts = (message: Message | undefined): string => {
  if (message === undefined) return '';
  let out = '';
  for (const block of message.blocks) if (block.type === 'text') out += block.text;
  return out;
};

const blockTypes = (message: Message | undefined): string =>
  message === undefined ? '' : message.blocks.map((block) => block.type).join(',');

const idsOf = (messages: readonly Message[]): string => messages.map((message) => message.id).join(',');

const evaluate = (id: CaseId): boolean => {
  if (id === 'prompt_idempotent_by_seq') {
    const folder = createFolder([]);
    const item = runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' });
    folder.apply(item);
    folder.apply(item);
    const messages = folder.messages();
    return messages.length === 1 && messages[0]?.seq === 1 && texts(messages[0]) === 'hi';
  }
  if (id === 'steer_idempotent_by_seq') {
    const folder = createFolder([]);
    const item = runtime(1, { type: 'steer.sent', sessionId: 's1', turnId: 't1', text: 'more' });
    folder.apply(item);
    folder.apply(item);
    const messages = folder.messages();
    return messages.length === 1 && messages[0]?.seq === 1 && texts(messages[0]) === 'more';
  }
  if (id === 'delta_adopts_seed') {
    const folder = createFolder([userMsg(1, 't1', 'hi'), assistantMsg(2, 't1', 'hello')]);
    folder.apply(agent(3, 't1', { type: 'text.delta', text: ' world' }));
    const messages = folder.messages();
    return messages.length === 2 && messages[1]?.seq === 2 && texts(messages[1]) === 'hello world';
  }
  if (id === 'delta_creates_and_coalesces') {
    const folder = createFolder([]);
    folder.apply(runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' }));
    folder.apply(agent(2, 't1', { type: 'text.delta', text: 'he' }));
    folder.apply(agent(3, 't1', { type: 'text.delta', text: 'llo' }));
    const messages = folder.messages();
    return (
      messages.length === 2 &&
      messages[1]?.role === 'assistant' &&
      messages[1]?.blocks.length === 1 &&
      texts(messages[1]) === 'hello'
    );
  }
  if (id === 'thinking_text_blocks') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'thinking.delta', text: 'h' }));
    folder.apply(agent(2, 't1', { type: 'text.delta', text: 'a' }));
    folder.apply(agent(3, 't1', { type: 'thinking.delta', text: 'i' }));
    const message = folder.messages()[0];
    return blockTypes(message) === 'thinking,text,thinking' && message?.blocks.length === 3;
  }
  if (id === 'tool_call_progress_result') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'tool.call', id: 'tool1', name: 'Bash', input: { cmd: 'ls' } }));
    folder.apply(agent(2, 't1', { type: 'tool.progress', id: 'tool1', output: 'a' }));
    folder.apply(agent(3, 't1', { type: 'tool.progress', id: 'tool1', output: 'b' }));
    folder.apply(agent(4, 't1', { type: 'tool.result', id: 'tool1', status: 'ok', result: 'done' }));
    const block = folder.messages()[0]?.blocks[0];
    return (
      block?.type === 'tool_call' && block.status === 'ok' && block.output === 'ab' && block.result === 'done'
    );
  }
  if (id === 'tool_result_without_call') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'tool.result', id: 'tool1', status: 'failed', name: 'Bash' }));
    const block = folder.messages()[0]?.blocks[0];
    return block?.type === 'tool_call' && block.id === 'tool1' && block.status === 'failed';
  }
  if (id === 'attention_answered') {
    const folder = createFolder([]);
    folder.apply(
      agent(1, 't1', {
        type: 'permission.request',
        request: { id: 'r1', kind: 'permission', title: 'Allow', createdAt: 1 },
      }),
    );
    folder.apply(runtime(2, { type: 'attention.answered', requestId: 'r1', outcome: { type: 'accepted' } }));
    const block = folder.messages()[0]?.blocks[0];
    return block?.type === 'attention' && block.outcome !== undefined;
  }
  if (id === 'attention_expired') {
    const folder = createFolder([]);
    folder.apply(
      agent(1, 't1', {
        type: 'permission.request',
        request: { id: 'r1', kind: 'permission', title: 'Allow', createdAt: 1 },
      }),
    );
    folder.apply(runtime(2, { type: 'attention.expired', requestId: 'r1' }));
    const block = folder.messages()[0]?.blocks[0];
    return (
      block?.type === 'attention' &&
      block.outcome !== undefined &&
      (block.outcome as { type?: string }).type === 'cancelled'
    );
  }
  if (id === 'attention_unknown_noop') {
    const folder = createFolder([userMsg(1, 't1', 'hi')]);
    folder.apply(
      runtime(2, { type: 'attention.answered', requestId: 'missing', outcome: { type: 'accepted' } }),
    );
    const messages = folder.messages();
    return messages.length === 1 && messages[0]?.blocks.length === 1;
  }
  if (id === 'rollback_cuts_turn') {
    const folder = createFolder([]);
    folder.apply(runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'one' }));
    folder.apply(agent(2, 't1', { type: 'text.delta', text: 'r1' }));
    folder.apply(runtime(3, { type: 'prompt.submitted', sessionId: 's1', turnId: 't2', text: 'two' }));
    folder.apply(agent(4, 't2', { type: 'text.delta', text: 'r2' }));
    folder.apply(runtime(5, { type: 'session.rolledBack', sessionId: 's1', turnId: 't2' }));
    const messages = folder.messages();
    return messages.length === 2 && messages[0]?.seq === 1 && messages[1]?.seq === 2;
  }
  if (id === 'session_created_clears') {
    const folder = createFolder([userMsg(1, 't1', 'hi')]);
    folder.apply(runtime(2, { type: 'session.created', sessionId: 's1' }));
    return folder.messages().length === 0;
  }
  if (id === 'injected_ports') {
    let counter = 0;
    const nextId = (): string => {
      counter += 1;
      return `local_fixed_${counter}`;
    };
    const folder = createFolder([], {
      now: () => 1234,
      nextId,
    });
    const first = folder.appendLocalUserMessage('s1', 'first');
    const second = folder.appendLocalUserMessage('s1', 'second');
    const messages = folder.messages();
    return (
      first === 'local_fixed_1' &&
      second === 'local_fixed_2' &&
      messages.length === 2 &&
      messages[0]?.id === 'local_fixed_1' &&
      messages[0]?.at === 1234 &&
      messages[1]?.at === 1234
    );
  }
  if (id === 'local_echo_client_id') {
    const folder = createFolder([]);
    const localId = folder.appendLocalUserMessage('s1', 'hello', undefined, 'req1');
    folder.apply(
      runtime(1, {
        type: 'prompt.submitted',
        sessionId: 's1',
        turnId: 't1',
        text: 'transformed',
        clientRequestId: 'req1',
      }),
    );
    const messages = folder.messages();
    return (
      localId.startsWith('local_') &&
      messages.length === 1 &&
      messages[0]?.id === 'msg_1' &&
      texts(messages[0]) === 'transformed'
    );
  }
  if (id === 'local_echo_legacy_text') {
    const folder = createFolder([]);
    folder.appendLocalUserMessage('s1', 'continue');
    folder.apply(runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: ' continue ' }));
    const messages = folder.messages();
    return messages.length === 1 && messages[0]?.id === 'msg_1';
  }
  if (id === 'discard_local') {
    const folder = createFolder([]);
    const localId = folder.appendLocalUserMessage('s1', 'hi');
    const first = folder.discardLocalMessage(localId);
    const second = folder.discardLocalMessage(localId);
    return first && !second && folder.messages().length === 0;
  }
  if (id === 'local_seq_after_max') {
    const folder = createFolder([userMsg(1, 't1', 'a'), userMsg(5, 't2', 'b')]);
    const before = maxMessageSeq(folder.messages());
    folder.appendLocalUserMessage('s1', 'draft');
    const messages = folder.messages();
    return before === 5 && messages[messages.length - 1]?.seq === 6;
  }
  if (id === 'usage_partial_merge') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'usage', contextTokens: 10, contextWindow: 100 }));
    folder.apply(agent(2, 't1', { type: 'usage', contextTokens: 20, contextWindow: undefined, costUsd: 1 }));
    const blocks = folder.messages()[0]?.blocks ?? [];
    const block = blocks[0];
    return (
      blocks.length === 1 &&
      block?.type === 'usage' &&
      block.contextTokens === 20 &&
      block.contextWindow === 100 &&
      block.costUsd === 1
    );
  }
  if (id === 'turn_completed_cancelled_usage') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'text.delta', text: 'x' }));
    folder.apply(
      agent(2, 't1', { type: 'turn.completed', stopReason: 'cancelled', usage: { contextTokens: 0 } }),
    );
    const afterCancel = folder.messages()[0];
    folder.apply(
      agent(3, 't1', { type: 'turn.completed', stopReason: 'end_turn', usage: { contextTokens: 5 } }),
    );
    const afterOk = folder.messages()[0];
    const hasUsage = (message: Message | undefined): boolean =>
      message?.blocks.some((block) => block.type === 'usage') === true;
    return !hasUsage(afterCancel) && hasUsage(afterOk);
  }
  if (id === 'compaction_moves_after_usage') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'compaction', status: 'started' }));
    folder.apply(agent(2, 't1', { type: 'usage', contextTokens: 5 }));
    folder.apply(
      agent(3, 't1', { type: 'compaction', status: 'completed', tokensBefore: 10, tokensAfter: 2 }),
    );
    const blocks = folder.messages()[0]?.blocks ?? [];
    const last = blocks[blocks.length - 1];
    return (
      blocks.length === 2 &&
      blocks[0]?.type === 'usage' &&
      last?.type === 'compaction' &&
      last.status === 'completed' &&
      last.tokensBefore === 10 &&
      last.tokensAfter === 2
    );
  }
  if (id === 'compaction_failed_without_start') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'compaction', status: 'failed' }));
    const blocks = folder.messages()[0]?.blocks ?? [];
    return blocks.length === 1 && blocks[0]?.type === 'compaction' && blocks[0].status === 'failed';
  }
  if (id === 'subagent_repeat_folds') {
    const folder = createFolder([]);
    folder.apply(
      agent(1, 't1', { type: 'subagent.started', agentId: 'a1', parentToolId: 'tool1', title: 'First' }),
    );
    folder.apply(
      agent(2, 't1', { type: 'subagent.started', agentId: 'a1', parentToolId: 'tool2', title: 'Second' }),
    );
    folder.apply(agent(3, 't1', { type: 'subagent.finished', agentId: 'a1', status: 'ok' }));
    const blocks = folder.messages()[0]?.blocks ?? [];
    const block = blocks[0];
    return (
      blocks.length === 1 &&
      block?.type === 'subagent' &&
      block.agentId === 'a1' &&
      block.parentToolId === 'tool2' &&
      block.title === 'Second' &&
      block.status === 'ok'
    );
  }
  if (id === 'task_lifecycle') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'task.started', taskId: 'task1', title: 'Task' }));
    folder.apply(agent(2, 't1', { type: 'task.updated', taskId: 'task1', output: 'a' }));
    folder.apply(agent(3, 't1', { type: 'task.updated', taskId: 'task1', output: 'b' }));
    folder.apply(agent(4, 't1', { type: 'task.finished', taskId: 'task1', status: 'failed' }));
    const blocks = folder.messages()[0]?.blocks ?? [];
    const block = blocks[0];
    return (
      blocks.length === 1 &&
      block?.type === 'task' &&
      block.taskId === 'task1' &&
      block.title === 'Task' &&
      block.output === 'ab' &&
      block.status === 'failed'
    );
  }
  if (id === 'diff_and_misc_blocks') {
    const folder = createFolder([]);
    folder.apply(agent(1, 't1', { type: 'tool.call', id: 'tool1', name: 'Edit' }));
    folder.apply(agent(2, 't1', { type: 'diff', path: 'a.ts', toolId: 'tool1', change: 'edit' }));
    folder.apply(agent(3, 't1', { type: 'plan', steps: [{ title: 'Step', status: 'pending' }] }));
    folder.apply(agent(4, 't1', { type: 'notice', level: 'info', message: 'n' }));
    folder.apply(agent(5, 't1', { type: 'retry', attempt: 1, reason: 'r', willRetry: true }));
    folder.apply(agent(6, 't1', { type: 'error', message: 'e', code: 'C' }));
    folder.apply(agent(7, 't1', { type: 'diff', path: 'b.ts', change: 'create' }));
    const blocks = folder.messages()[0]?.blocks ?? [];
    return (
      blocks.length === 6 &&
      blockTypes(folder.messages()[0]) === 'tool_call,plan,notice,retry,error,diff' &&
      blocks[0]?.type === 'tool_call' &&
      blocks[0].activity?.changes?.[0]?.path === 'a.ts' &&
      blocks[0].activity?.changes?.[0]?.change === 'edit' &&
      blocks[4]?.type === 'error' &&
      blocks[4].message === 'e' &&
      blocks[5]?.type === 'diff' &&
      blocks[5].path === 'b.ts' &&
      blocks[5].change === 'create'
    );
  }
  if (id === 'batch_equals_sequential') {
    const items = [
      runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' }),
      agent(2, 't1', { type: 'text.delta', text: 'he' }),
      agent(3, 't1', { type: 'text.delta', text: 'llo' }),
      agent(4, 't1', { type: 'tool.call', id: 'tool1', name: 'Bash' }),
    ];
    const batched = createFolder([]);
    batched.applyBatch(items);
    const sequential = createFolder([]);
    for (const item of items) sequential.apply(item);
    const a = batched.messages();
    const b = sequential.messages();
    return a.length === b.length && JSON.stringify(a) === JSON.stringify(b) && texts(a[1]) === 'hello';
  }
  if (id === 'ignored_runtime_event') {
    const folder = createFolder([]);
    folder.apply(runtime(1, { type: 'state', sessionId: 's1' }));
    folder.apply(runtime(2, { type: 'raw', sessionId: 's1' }));
    folder.apply(agent(3, 't1', { type: 'session.info', title: 'ignored' }));
    return folder.messages().length === 0;
  }
  if (id === 'merge_older_exact') {
    const older = [userMsg(1, 't1', 'a'), assistantMsg(2, 't1', 'reply'), userMsg(3, 't2', 'b')];
    const core = [userMsg(4, 't2', 'b'), assistantMsg(5, 't2', 'r2')];
    const merged = mergeOlderMessages(older, core);
    return merged.length === 4 && idsOf(merged) === 'm1,m2,m4,m5';
  }
  if (id === 'merge_older_prefix_corroborated') {
    const older = [
      userMsg(1, 't1', 'old'),
      assistantMsg(2, 't1', 'old reply'),
      userMsg(3, 't2', 'continue\n[attachment]'),
      assistantMsg(4, 't2', 'reply'),
    ];
    const core = [userMsg(5, 't3', 'continue'), assistantMsg(6, 't3', 'reply')];
    const merged = mergeOlderMessages(older, core);
    return merged.length === 4 && idsOf(merged) === 'm1,m2,m5,m6';
  }
  if (id === 'merge_older_latest_corroborated') {
    const older = [
      userMsg(1, 't1', 'x'),
      assistantMsg(2, 't1', 'r1'),
      userMsg(3, 't2', 'x'),
      assistantMsg(4, 't2', 'r2'),
    ];
    const core = [userMsg(5, 't3', 'x'), assistantMsg(6, 't3', 'r2')];
    const merged = mergeOlderMessages(older, core);
    return merged.length === 4 && idsOf(merged) === 'm1,m2,m5,m6';
  }
  if (id === 'merge_older_no_anchor') {
    const older = [userMsg(1, 't1', 'x')];
    const coreEmpty: Message[] = [];
    const coreAssistant = [assistantMsg(2, 't1', 'reply')];
    const coreEmptyAnchor = [userMsg(3, 't1', '   ')];
    const r1 = mergeOlderMessages(older, coreEmpty);
    const r2 = mergeOlderMessages([], coreAssistant);
    const r3 = mergeOlderMessages(older, coreAssistant);
    const r4 = mergeOlderMessages(older, coreEmptyAnchor);
    return r1.length === 1 && r2.length === 1 && r3.length === 2 && r4.length === 2 && idsOf(r4) === 'm1,m3';
  }
  if (id === 'merge_older_native_suffix') {
    const older = [
      userMsg(1, 't1', 'can you inspect the authentication middleware'),
      assistantMsg(2, 't1', 'auth middleware answer'),
      userMsg(3, 't2', 'now summarize all failing integration tests'),
      assistantMsg(4, 't2', 'integration summary answer'),
    ];
    const core = [
      userMsg(5, 't3', 'earlier conversation prompt before the retained window'),
      assistantMsg(6, 't3', 'earlier answer'),
      userMsg(7, 't4', 'can you inspect the authentication middleware'),
      assistantMsg(8, 't4', 'auth middleware answer'),
      userMsg(9, 't5', 'now summarize all failing integration tests'),
      assistantMsg(10, 't5', 'integration summary answer'),
    ];
    const merged = mergeOlderMessages(older, core);
    return merged.length === core.length && idsOf(merged) === idsOf(core);
  }
  return false;
};

export const checkFoldCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const foldCasesHold = () => lastCase === 'none' || caseHolds;

// --- Explored fold-operation sequences ------------------------------------
type OpId =
  | 'prompt_t1'
  | 'steer_t1'
  | 'delta_t1'
  | 'tool_t1'
  | 'rollback_t1'
  | 'local_append'
  | 'local_reconcile'
  | 'local_discard';

let ops: OpId[] = [];
let exploredSeqOk = true;
let exploredBatchOk = true;
let exploredIdempotentOk = true;
let exploredLocalOk = true;
let exploredRollbackOk = true;
let exploredDiscardOk = true;
let exploredMergeShapeOk = true;
let exploredMergeSuffixOk = true;

const opStream = (op: OpId): StreamItem | null => {
  if (op === 'prompt_t1') {
    return runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' });
  }
  if (op === 'steer_t1') {
    return runtime(2, { type: 'steer.sent', sessionId: 's1', turnId: 't1', text: 'more' });
  }
  if (op === 'delta_t1') return agent(3, 't1', { type: 'text.delta', text: 'x' });
  if (op === 'tool_t1') return agent(4, 't1', { type: 'tool.call', id: 'tool1', name: 'Bash' });
  if (op === 'rollback_t1') {
    return runtime(5, { type: 'session.rolledBack', sessionId: 's1', turnId: 't1' });
  }
  if (op === 'local_reconcile') {
    return runtime(1, {
      type: 'prompt.submitted',
      sessionId: 's1',
      turnId: 't1',
      text: 'hi',
      clientRequestId: 'req1',
    });
  }
  return null;
};

const itemsOfOps = (sequence: readonly OpId[]): StreamItem[] => {
  let out: StreamItem[] = [];
  for (const op of sequence) {
    const item = opStream(op);
    if (item !== null) out = [...out, item];
  }
  return out;
};

const replayFoldOps = (sequence: readonly OpId[]): ReturnType<typeof createFolder> => {
  const folder = createFolder([]);
  let localIds: string[] = [];
  for (const op of sequence) {
    if (op === 'local_append') {
      localIds = [...localIds, folder.appendLocalUserMessage('s1', 'hi', undefined, 'req1')];
      continue;
    }
    if (op === 'local_discard') {
      const id = localIds[localIds.length - 1];
      if (id !== undefined) folder.discardLocalMessage(id);
      continue;
    }
    const item = opStream(op);
    if (item !== null) folder.apply(item);
  }
  return folder;
};

const messagesJson = (messages: readonly Message[]): string => JSON.stringify(messages);

const normalizedMessagesJson = (messages: readonly Message[]): string =>
  JSON.stringify(
    messages.map((message) => (message.id.startsWith('local_') ? { ...message, id: 'local' } : message)),
  );

const checkSeqOrdered = (sequence: readonly OpId[]): boolean => {
  const messages = replayFoldOps(sequence).messages();
  for (let i = 1; i < messages.length; i += 1) {
    const prev = messages[i - 1];
    const current = messages[i];
    if (prev === undefined || current === undefined || current.seq <= prev.seq) return false;
  }
  const seen: string[] = [];
  for (const message of messages) {
    if (seen.includes(message.id)) return false;
    seen.push(message.id);
  }
  return true;
};

const checkBatchEqualsSequential = (sequence: readonly OpId[]): boolean => {
  const items = itemsOfOps(sequence);
  const batched = createFolder([]);
  batched.applyBatch(items);
  const sequential = createFolder([]);
  for (const item of items) sequential.apply(item);
  if (messagesJson(batched.messages()) !== messagesJson(sequential.messages())) return false;
  if (!sequence.includes('local_append') && !sequence.includes('local_discard')) {
    if (messagesJson(replayFoldOps(sequence).messages()) !== messagesJson(batched.messages())) {
      return false;
    }
  }
  return true;
};

const isAuthoritativeRuntimeOp = (op: OpId): boolean =>
  op === 'prompt_t1' || op === 'steer_t1' || op === 'local_reconcile';

const checkIdempotentDuplicates = (sequence: readonly OpId[]): boolean => {
  const deduped: OpId[] = [];
  for (const op of sequence) {
    if (isAuthoritativeRuntimeOp(op) && deduped.includes(op)) continue;
    deduped.push(op);
  }
  if (
    normalizedMessagesJson(replayFoldOps(sequence).messages()) !==
    normalizedMessagesJson(replayFoldOps(deduped).messages())
  ) {
    return false;
  }
  // prompt_t1 and local_reconcile share seq 1; the second must not stack.
  if (sequence.includes('prompt_t1') && sequence.includes('local_reconcile')) {
    return replayFoldOps(sequence).messages().length === 1;
  }
  return true;
};

const checkLocalReconcileOrDiscard = (sequence: readonly OpId[]): boolean => {
  if (sequence.length !== 2) return true;
  if (sequence[0] === 'local_append' && sequence[1] === 'local_reconcile') {
    const messages = replayFoldOps(sequence).messages();
    return messages.length === 1 && messages[0]?.id === 'msg_1';
  }
  if (sequence[0] === 'local_append' && sequence[1] === 'local_discard') {
    return replayFoldOps(sequence).messages().length === 0;
  }
  return true;
};

const checkRollback = (sequence: readonly OpId[]): boolean => {
  if (sequence.length !== 2) return true;
  if (sequence[0] === 'prompt_t1' && sequence[1] === 'rollback_t1') {
    return replayFoldOps(sequence).messages().length === 0;
  }
  if (sequence[0] === 'rollback_t1' && sequence[1] === 'prompt_t1') {
    const messages = replayFoldOps(sequence).messages();
    return messages.length === 1 && messages[0]?.seq === 1;
  }
  return true;
};

const checkLocalDiscardIdempotent = (): boolean => {
  const folder = createFolder([]);
  folder.apply(runtime(1, { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' }));
  const localId = folder.appendLocalUserMessage('s1', 'draft', undefined, 'req2');
  const first = folder.discardLocalMessage(localId);
  const second = folder.discardLocalMessage(localId);
  const messages = folder.messages();
  return first && !second && messages.length === 1 && messages[0]?.id === 'msg_1';
};

const checkMergeShape = (): boolean => {
  const older = [
    userMsg(1, 't1', 'a'),
    assistantMsg(2, 't1', 'r'),
    userMsg(3, 't2', 'b'),
    assistantMsg(4, 't2', 'r2'),
  ];
  const core = [userMsg(5, 't3', 'b'), assistantMsg(6, 't3', 'r2'), userMsg(7, 't4', 'c')];
  const merged = mergeOlderMessages(older, core);
  for (let k = 0; k <= older.length; k += 1) {
    const expected = [...older.slice(0, k), ...core];
    if (idsOf(merged) === idsOf(expected)) return true;
  }
  return false;
};

const checkMergeSuffix = (): boolean => {
  const older = [
    userMsg(1, 't1', 'can you inspect the authentication middleware'),
    assistantMsg(2, 't1', 'auth middleware answer'),
  ];
  const core = [
    userMsg(3, 't2', 'earlier prompt'),
    assistantMsg(4, 't2', 'earlier reply'),
    userMsg(5, 't3', 'can you inspect the authentication middleware'),
    assistantMsg(6, 't3', 'auth middleware answer'),
  ];
  return idsOf(mergeOlderMessages(older, core)) === idsOf(core);
};

const seqOfOp = (op: OpId): number | null => {
  const item = opStream(op);
  return item === null ? null : item.seq;
};

export const pushFoldOp = (op: OpId) => {
  if (ops.length >= 2) return;
  // Real stream items arrive in non-decreasing seq order (duplicates share a
  // seq and are folded idempotently).
  let lastSeq = 0;
  for (const existing of ops) {
    const existingSeq = seqOfOp(existing);
    if (existingSeq !== null && existingSeq > lastSeq) lastSeq = existingSeq;
  }
  const nextSeq = seqOfOp(op);
  if (nextSeq !== null && nextSeq < lastSeq) return;
  ops = [...ops, op];
  exploredSeqOk = checkSeqOrdered(ops);
  exploredBatchOk = checkBatchEqualsSequential(ops);
  exploredIdempotentOk = checkIdempotentDuplicates(ops);
  exploredLocalOk = checkLocalReconcileOrDiscard(ops);
  exploredRollbackOk = checkRollback(ops);
  exploredDiscardOk = checkLocalDiscardIdempotent();
  exploredMergeShapeOk = checkMergeShape();
  exploredMergeSuffixOk = checkMergeSuffix();
};

export const exploredSeqOrdered = () => exploredSeqOk;
export const exploredBatchEqualsSequential = () => exploredBatchOk;
export const exploredIdempotentDuplicates = () => exploredIdempotentOk;
export const exploredLocalReconcileOrDiscard = () => exploredLocalOk;
export const exploredRollback = () => exploredRollbackOk;
export const localDiscardIdempotentPreservesAuthoritative = () => exploredDiscardOk;
export const mergeShapePreservesCore = () => exploredMergeShapeOk;
export const mergeSuffixReturnsCore = () => exploredMergeSuffixOk;
