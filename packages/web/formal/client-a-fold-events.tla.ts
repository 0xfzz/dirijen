/**
 * DIRECT — exercises `packages/web/src/client/thread/fold-events.ts`
 * (`createFoldEvents`: `applyRuntime` and `applyAgent`) and
 * `packages/web/src/client/thread/fold-types.ts` event shapes with an
 * in-memory dependency harness.
 *
 * State: `lastCase` selects one of 14 fold-events scenarios; `caseHolds`
 * records the evaluated result in the action.
 * Actions: `checkFoldEventsCase`.
 * Bounds: fixed messages/turns/tool/task/request ids, at most 3 messages per
 * scenario, literal event payloads for each runtime/agent event branch.
 * Properties: `foldEventsCasesHold` — session.created/deleted clear
 * messages/open/turnStart/model and mark dirty; prompt.submitted/steer.sent
 * call removeLocalMatching with clientRequestId/attachments, record turn
 * starts, are idempotent against an authoritative message at the same seq while
 * still creating a bubble over a synthetic local echo, copy optional payload
 * fields/model and clear open / close main; rollback cuts at the turn start
 * seq and prunes later turn starts; attention answered/expired settle with the
 * outcome/cancelled; recall updates the latest matching user turn; agent
 * deltas append text/thinking; tool.call updates or creates blocks preserving
 * meaningful input/title/kind/locations; tool.progress appends output or
 * creates a block; tool.result updates or creates with name/title/input/
 * result fields; diff/plan/notice/retry/request/error append their blocks;
 * subagent.started folds repeats and finished updates matching blocks across
 * messages; task.started/updated/finished drive running tasks and fallback
 * blocks; usage and non-cancelled turn.completed merge usage (cancelled usage
 * ignored) and main turn completion closes; compaction started pushes while an
 * outcome updates its opened block and moves it after later usage blocks;
 * session.started sets the model on open main; turn.started closes only main;
 * unknown events are ignored.
 * Exclusions: fold.ts message ordering/coalescing (covered by
 * `thread-fold.tla.ts`), React hooks, SSE watermark filtering, plugin event
 * folders, rendering.
 */
import type { Block, Message, MessageRole } from '@dirijen/web-sdk';
import { createFoldEvents } from '../src/client/thread/fold-events.ts';
import type { AgentEvent, RuntimeEvent, Where } from '../src/client/thread/fold-types.ts';

type CaseId =
  | 'session_clear'
  | 'prompt_submitted'
  | 'prompt_idempotent_and_local'
  | 'steer_sent'
  | 'rollback_and_recall'
  | 'attention_events'
  | 'session_started_and_turn'
  | 'text_thinking_deltas'
  | 'tool_call_progress'
  | 'tool_result'
  | 'blocks_and_usage'
  | 'subagent_lifecycle'
  | 'task_lifecycle'
  | 'compaction_lifecycle';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const msg = (
  id: string,
  seq: number,
  role: MessageRole,
  blocks: Block[],
  extra?: Partial<Message>,
): Message =>
  ({
    id,
    sessionId: 's1',
    seq,
    at: seq,
    role,
    blocks,
    ...extra,
  }) as unknown as Message;

const where = (seq: number, turnId = 't1', agentId?: string): Where =>
  ({ seq, turnId, ...(agentId !== undefined ? { agentId } : {}) }) as unknown as Where;

const runtimeEvent = (event: unknown): RuntimeEvent => event as RuntimeEvent;
const agentEvent = (event: unknown): AgentEvent => event as AgentEvent;

interface Harness {
  readonly events: ReturnType<typeof createFoldEvents>;
  messages: Message[];
  open: Map<string, number>;
  turnStart: Map<string, number>;
  modelCalls: Array<string | undefined>;
  dirty: number;
  appendCalls: Array<{ messageId: string; kind: string; text: string }>;
  closedMain: Array<string | undefined>;
  removeLocalCalls: Array<{ text: string; clientRequestId?: string }>;
  settleCalls: Array<{ requestId: string; outcome: unknown }>;
  mergedUsage: Array<Record<string, unknown>>;
  touchedMessages: number[];
  touchedBlocks: number[];
  pushed: Array<{ seq: number; role: MessageRole }>;
  compaction:
    | { message: Message; index: number; blockIndex: number; block: Extract<Block, { type: 'compaction' }> }
    | undefined;
  assistant: Message;
  model: string | undefined;
}

const harness = (options?: {
  messages?: Message[];
  assistant?: Message;
  open?: Record<string, number>;
  turnStart?: Record<string, number>;
}): Harness => {
  const messages = options?.messages ?? [];
  const assistant =
    options?.assistant ??
    messages.find((message) => message.role === 'assistant') ??
    msg('a0', 99, 'assistant', []);
  const h: Harness = {
    events: undefined as never,
    messages,
    open: new Map(Object.entries(options?.open ?? {})),
    turnStart: new Map(Object.entries(options?.turnStart ?? {})),
    modelCalls: [],
    dirty: 0,
    appendCalls: [],
    closedMain: [],
    removeLocalCalls: [],
    settleCalls: [],
    mergedUsage: [],
    touchedMessages: [],
    touchedBlocks: [],
    pushed: [],
    compaction: undefined,
    assistant,
    model: undefined,
  };
  const searchable = (): readonly Message[] =>
    h.messages.includes(h.assistant) ? h.messages : [h.assistant, ...h.messages];
  const findToolBlock = (id: string) => {
    for (const message of searchable()) {
      for (const block of message.blocks) {
        if (block.type === 'tool_call' && block.id === id) return block;
      }
    }
    return undefined;
  };
  const findTaskBlock = (taskId: string) => {
    for (const message of searchable()) {
      for (const block of message.blocks) {
        if (block.type === 'task' && block.taskId === taskId) return block;
      }
    }
    return undefined;
  };
  const findSubagentBlock = (agentId: string) => {
    for (const message of searchable()) {
      for (const block of message.blocks) {
        if (block.type === 'subagent' && block.agentId === agentId) return block;
      }
    }
    return undefined;
  };
  const deps = {
    messages: h.messages,
    open: h.open,
    turnStart: h.turnStart,
    clearDirty: () => {
      h.dirty += 1;
    },
    setModel: (value: string | undefined) => {
      h.model = value;
      h.modelCalls.push(value);
    },
    authorKey: (turnId?: string, agentId?: string) => `${turnId ?? ''}:${agentId ?? 'main'}`,
    appendText: (message: Message, kind: 'text' | 'thinking', text: string) => {
      h.appendCalls.push({ messageId: message.id, kind, text });
      const last = message.blocks[message.blocks.length - 1];
      if (last !== undefined && last.type === kind) {
        last.text += text;
      } else {
        message.blocks.push({ type: kind, text });
      }
    },
    assistantFor: () => h.assistant,
    closeMain: (turnId?: string) => {
      h.closedMain.push(turnId);
    },
    findSubagentBlock,
    findTaskBlock,
    findToolBlock,
    hasMeaningfulInput: (value: unknown) => {
      if (typeof value === 'object' && value !== null) {
        return Object.keys(value as Record<string, unknown>).length > 0;
      }
      return value !== undefined && value !== '';
    },
    mergeUsage: (message: Message, usage: Record<string, unknown>) => {
      h.mergedUsage.push({ messageId: message.id, ...usage });
    },
    openCompaction: () => h.compaction,
    push: (at: Where, role: MessageRole) => {
      const message = msg(`m${at.seq}`, at.seq, role, [], {
        ...(at.turnId !== undefined ? { turnId: at.turnId } : {}),
      });
      h.messages.push(message);
      h.pushed.push({ seq: at.seq, role });
      const index = h.messages.length - 1;
      if (role === 'assistant') h.assistant = message;
      return { index, message };
    },
    removeLocalMatching: (text: string, clientRequestId?: string) => {
      h.removeLocalCalls.push({ text, ...(clientRequestId !== undefined ? { clientRequestId } : {}) });
      for (let index = h.messages.length - 1; index >= 0; index -= 1) {
        const candidate = h.messages[index];
        if (candidate === undefined || !candidate.id.startsWith('local_')) continue;
        const content = candidate.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('');
        const req = (candidate as Message & { clientRequestId?: string }).clientRequestId;
        if (
          (clientRequestId !== undefined && req === clientRequestId) ||
          (clientRequestId === undefined && content === text)
        ) {
          h.messages.splice(index, 1);
        }
      }
    },
    settleAttention: (requestId: string, outcome: unknown) => {
      h.settleCalls.push({ requestId, outcome });
    },
    touchBlockAt: (message: Message, blockIndex: number) => {
      h.touchedBlocks.push(blockIndex);
      return message.blocks[blockIndex] as never;
    },
    touchMessage: (index: number) => {
      h.touchedMessages.push(index);
      return h.messages[index] as Message;
    },
  };
  (h as { events: ReturnType<typeof createFoldEvents> }).events = createFoldEvents(deps as never);
  return h;
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'session_clear') {
    const h = harness({
      messages: [msg('m1', 1, 'user', [{ type: 'text', text: 'hi' }])],
      open: { 't1:main': 0 },
      turnStart: { t1: 1 },
    });
    h.model = 'existing';
    h.events.applyRuntime(runtimeEvent({ type: 'session.created' }), where(3));
    const afterCreate =
      h.messages.length === 0 &&
      h.open.size === 0 &&
      h.turnStart.size === 0 &&
      h.dirty === 1 &&
      h.model === undefined;
    const h2 = harness({ messages: [msg('m1', 1, 'user', [{ type: 'text', text: 'hi' }])] });
    h2.events.applyRuntime(runtimeEvent({ type: 'session.deleted' }), where(4));
    return afterCreate && h2.messages.length === 0 && h2.modelCalls[h2.modelCalls.length - 1] === undefined;
  }
  if (id === 'prompt_submitted') {
    const h = harness();
    h.open.set('t1:main', 0);
    h.events.applyRuntime(
      runtimeEvent({
        type: 'prompt.submitted',
        sessionId: 's1',
        turnId: 't1',
        text: 'hello',
        model: 'model-1',
        clientRequestId: 'req1',
        attachments: [{ id: 'att1' }],
        sessionMentions: [{ id: 'sess' }],
        promptReferences: [{ id: 'ref' }],
        coordinationTargets: [{ id: 'target' }],
        syntheticText: true,
      }),
      where(1),
    );
    const message = h.messages.find((candidate) => candidate.role === 'user');
    const block = message?.blocks[0];
    return (
      h.removeLocalCalls.length === 1 &&
      h.removeLocalCalls[0]?.text === 'hello' &&
      h.removeLocalCalls[0]?.clientRequestId === 'req1' &&
      h.turnStart.get('t1') === 1 &&
      h.open.size === 0 &&
      h.model === 'model-1' &&
      message !== undefined &&
      block?.type === 'text' &&
      block.text === 'hello' &&
      message.attachments?.length === 1 &&
      message.sessionMentions?.length === 1 &&
      message.promptReferences?.length === 1 &&
      message.coordinationTargets?.length === 1 &&
      message.syntheticText === true
    );
  }
  if (id === 'prompt_idempotent_and_local') {
    const authoritative = harness({
      messages: [msg('m1', 1, 'user', [{ type: 'text', text: 'already' }])],
    });
    authoritative.events.applyRuntime(
      runtimeEvent({ type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'already' }),
      where(1),
    );
    const local = harness({
      messages: [msg('local_1', 1, 'user', [{ type: 'text', text: 'echo' }])],
    });
    local.events.applyRuntime(
      runtimeEvent({ type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'echo' }),
      where(1),
    );
    return (
      authoritative.messages.length === 1 &&
      authoritative.pushed.length === 0 &&
      authoritative.turnStart.get('t1') === 1 &&
      authoritative.removeLocalCalls.length === 1 &&
      local.pushed.length === 1 &&
      local.messages.some((message) => message.role === 'user' && message.id === 'm1')
    );
  }
  if (id === 'steer_sent') {
    const h = harness();
    h.events.applyRuntime(
      runtimeEvent({
        type: 'steer.sent',
        sessionId: 's1',
        turnId: 't2',
        text: 'steer',
        clientRequestId: 'req2',
        syntheticText: true,
      }),
      where(2),
    );
    return (
      h.removeLocalCalls.length === 1 &&
      h.removeLocalCalls[0]?.clientRequestId === 'req2' &&
      h.pushed.length === 1 &&
      h.closedMain.length === 1 &&
      h.closedMain[0] === 't2' &&
      h.messages[0]?.syntheticText === true &&
      h.messages[0]?.turnId === 't2'
    );
  }
  if (id === 'rollback_and_recall') {
    const h = harness({
      messages: [
        msg('m1', 1, 'user', [{ type: 'text', text: 'one' }], { turnId: 't1' }),
        msg('m2', 2, 'assistant', [{ type: 'text', text: 'two' }], { turnId: 't1' }),
        msg('m3', 4, 'user', [{ type: 'text', text: 'three' }], { turnId: 't2' }),
      ],
      turnStart: { t1: 1, t2: 4 },
    });
    h.open.set('t2:main', 2);
    h.events.applyRuntime(runtimeEvent({ type: 'session.rolledBack', turnId: 't2' }), where(5));
    const cutOk =
      h.messages.length === 2 && h.open.size === 0 && h.turnStart.has('t1') && !h.turnStart.has('t2');
    const h2 = harness({
      messages: [
        msg('m1', 1, 'user', [{ type: 'text', text: 'old' }], { turnId: 't1' }),
        msg('m2', 2, 'user', [{ type: 'text', text: 'new' }], { turnId: 't2' }),
      ],
    });
    h2.events.applyRuntime(
      runtimeEvent({
        type: 'recall.applied',
        sessionId: 's1',
        turnId: 't2',
        query: 'q',
        scope: 'repo',
        references: [{ id: 'r' }],
        latencyMs: 3,
        redactionCount: 1,
      }),
      where(3),
    );
    const recalled = h2.messages[1]?.recall;
    const unknownCut = harness({ messages: [msg('m1', 1, 'user', [])] });
    unknownCut.events.applyRuntime(runtimeEvent({ type: 'session.rolledBack', turnId: 'missing' }), where(2));
    return (
      cutOk &&
      recalled?.query === 'q' &&
      recalled?.scope === 'repo' &&
      recalled?.references.length === 1 &&
      recalled?.latencyMs === 3 &&
      recalled?.redactionCount === 1 &&
      h2.messages[0]?.recall === undefined &&
      unknownCut.messages.length === 1
    );
  }
  if (id === 'attention_events') {
    const h = harness();
    h.events.applyRuntime(
      runtimeEvent({ type: 'attention.answered', requestId: 'r1', outcome: { type: 'approved' } }),
      where(1),
    );
    h.events.applyRuntime(runtimeEvent({ type: 'attention.expired', requestId: 'r2' }), where(2));
    h.events.applyRuntime(runtimeEvent({ type: 'unknown.event' }), where(3));
    return (
      h.settleCalls.length === 2 &&
      h.settleCalls[0]?.requestId === 'r1' &&
      (h.settleCalls[0]?.outcome as { type?: string } | undefined)?.type === 'approved' &&
      h.settleCalls[1]?.requestId === 'r2' &&
      (h.settleCalls[1]?.outcome as { type?: string } | undefined)?.type === 'cancelled' &&
      h.messages.length === 0
    );
  }
  if (id === 'session_started_and_turn') {
    const main = msg('m1', 1, 'assistant', [{ type: 'text', text: 'x' }]);
    const h = harness({ messages: [main], open: { 't1:main': 0 } });
    h.events.applyAgent(agentEvent({ type: 'session.started', sessionId: 's1' }), where(2));
    const noModel = h.modelCalls.length === 0 && main.model === undefined;
    h.events.applyAgent(agentEvent({ type: 'session.started', sessionId: 's1', model: 'm2' }), where(2));
    const withModel = h.model === 'm2' && main.model === 'm2';
    h.events.applyAgent(agentEvent({ type: 'turn.started', sessionId: 's1', turnId: 't1' }), where(3));
    const mainClosed = h.closedMain.length === 1 && h.closedMain[0] === 't1';
    h.events.applyAgent(
      agentEvent({ type: 'turn.started', sessionId: 's1', turnId: 't1' }),
      where(3, 't1', 'a1'),
    );
    return noModel && withModel && mainClosed && h.closedMain.length === 1 && h.appendCalls.length === 0;
  }
  if (id === 'text_thinking_deltas') {
    const h = harness();
    h.events.applyAgent(agentEvent({ type: 'text.delta', text: 'he' }), where(1));
    h.events.applyAgent(agentEvent({ type: 'text.delta', text: 'llo' }), where(2));
    h.events.applyAgent(agentEvent({ type: 'thinking.delta', text: 'hmm' }), where(3));
    const assistant = h.assistant;
    const types = assistant?.blocks.map((block) => block.type).join(',');
    return (
      h.appendCalls.length === 3 &&
      h.appendCalls[0]?.kind === 'text' &&
      h.appendCalls[2]?.kind === 'thinking' &&
      types === 'text,thinking' &&
      assistant?.blocks[0]?.type === 'text' &&
      assistant.blocks[0].text === 'hello'
    );
  }
  if (id === 'tool_call_progress') {
    const h = harness({
      messages: [
        msg('a1', 1, 'assistant', [
          {
            type: 'tool_call',
            id: 'tool1',
            name: 'bash',
            status: 'in_progress',
            input: { command: 'ls' },
          },
        ]),
      ],
    });
    h.events.applyAgent(
      agentEvent({
        type: 'tool.call',
        id: 'tool1',
        name: 'bash',
        input: { command: '' },
        title: '',
        kind: 'execute',
      }),
      where(2),
    );
    const block = h.messages[0]?.blocks[0];
    const preservedInput = block?.type === 'tool_call' && block.input !== undefined;
    h.events.applyAgent(
      agentEvent({
        type: 'tool.call',
        id: 'tool1',
        name: 'bash',
        input: { command: 'pwd' },
        title: 'Pwd',
        locations: [{ path: '/w' }],
      }),
      where(3),
    );
    const updated = h.messages[0]?.blocks[0];
    h.events.applyAgent(
      agentEvent({
        type: 'tool.call',
        id: 'tool2',
        name: 'read_file',
        input: { file_path: 'a.ts' },
        title: 'Read',
        kind: 'read',
      }),
      where(4),
    );
    const created = h.messages[0]?.blocks[1];
    h.events.applyAgent(agentEvent({ type: 'tool.progress', id: 'tool1', output: 'a' }), where(5));
    h.events.applyAgent(agentEvent({ type: 'tool.progress', id: 'tool1', output: 'b' }), where(6));
    h.events.applyAgent(agentEvent({ type: 'tool.progress', id: 'tool3', output: 'new' }), where(7));
    const progress = h.messages[0]?.blocks[0];
    const progressCreated = h.messages[0]?.blocks[2];
    return (
      preservedInput &&
      updated?.type === 'tool_call' &&
      updated.title === 'Pwd' &&
      updated.kind === 'execute' &&
      updated.locations?.length === 1 &&
      created?.type === 'tool_call' &&
      created.id === 'tool2' &&
      created.status === 'in_progress' &&
      created.kind === 'read' &&
      progress?.type === 'tool_call' &&
      progress.output === 'ab' &&
      progressCreated?.type === 'tool_call' &&
      progressCreated.id === 'tool3' &&
      progressCreated.name === 'tool3' &&
      progressCreated.output === 'new'
    );
  }
  if (id === 'tool_result') {
    const h = harness({
      messages: [
        msg('a1', 1, 'assistant', [
          {
            type: 'tool_call',
            id: 'tool1',
            name: 'bash',
            status: 'in_progress',
          },
        ]),
      ],
    });
    h.events.applyAgent(
      agentEvent({
        type: 'tool.result',
        id: 'tool1',
        status: 'ok',
        result: 'done',
        title: 'Title',
        name: 'bash2',
        input: { command: 'ls' },
        kind: 'execute',
        locations: [{ path: '/x' }],
      }),
      where(2),
    );
    h.events.applyAgent(
      agentEvent({ type: 'tool.result', id: 'tool2', status: 'failed', title: 'OnlyTitle' }),
      where(3),
    );
    h.events.applyAgent(
      agentEvent({ type: 'tool.result', id: 'tool3', status: 'ok', name: 'Named', result: { x: 1 } }),
      where(4),
    );
    const updated = h.messages[0]?.blocks[0];
    const createdTitle = h.messages[0]?.blocks[1];
    const createdName = h.messages[0]?.blocks[2];
    return (
      updated?.type === 'tool_call' &&
      updated.status === 'ok' &&
      updated.result === 'done' &&
      updated.title === 'Title' &&
      updated.name === 'bash2' &&
      updated.kind === 'execute' &&
      updated.locations?.length === 1 &&
      createdTitle?.type === 'tool_call' &&
      createdTitle.id === 'tool2' &&
      createdTitle.name === 'OnlyTitle' &&
      createdTitle.status === 'failed' &&
      createdName?.type === 'tool_call' &&
      createdName.name === 'Named' &&
      createdName.result !== undefined
    );
  }
  if (id === 'blocks_and_usage') {
    const h = harness();
    h.events.applyAgent(agentEvent({ type: 'diff', path: 'a.ts', toolId: 't1', unified: '@@' }), where(1));
    h.events.applyAgent(
      agentEvent({
        type: 'plan',
        steps: [{ title: 'step1', status: 'pending' }, { title: 'step2' }],
        title: 'Plan',
      }),
      where(2),
    );
    h.events.applyAgent(agentEvent({ type: 'notice', level: 'info', message: 'note' }), where(3));
    h.events.applyAgent(
      agentEvent({ type: 'retry', attempt: 2, reason: 'timeout', willRetry: true }),
      where(4),
    );
    h.events.applyAgent(
      agentEvent({
        type: 'permission.request',
        request: {
          id: 'req1',
          kind: 'permission',
          title: 'Allow',
          createdAt: 10,
          detail: 'why',
          options: [{ id: 'a', label: 'A', kind: 'allow_once' }],
          questions: [{ id: 'q', header: 'H', question: 'Q?' }],
        },
      }),
      where(5),
    );
    h.events.applyAgent(
      agentEvent({ type: 'error', message: 'boom', code: 'E1', failureClass: 'transient' }),
      where(6),
    );
    h.events.applyAgent(agentEvent({ type: 'usage', inputTokens: 5 }), where(7));
    h.events.applyAgent(
      agentEvent({ type: 'turn.completed', usage: { outputTokens: 3 }, stopReason: 'end_turn' }),
      where(8),
    );
    h.events.applyAgent(
      agentEvent({ type: 'turn.completed', usage: { outputTokens: 9 }, stopReason: 'cancelled' }),
      where(9),
    );
    h.events.applyAgent(agentEvent({ type: 'usage', inputTokens: 1 }), where(10, 't1', 'a1'));
    const types = h.assistant.blocks.map((block) => block.type).join(',');
    return (
      types === 'diff,plan,notice,retry,attention,error' &&
      h.mergedUsage.length === 3 &&
      h.mergedUsage[0]?.['inputTokens'] === 5 &&
      h.mergedUsage[1]?.['outputTokens'] === 3 &&
      h.mergedUsage[2]?.['inputTokens'] === 1 &&
      h.closedMain.length === 2 &&
      h.closedMain[0] === 't1' &&
      h.closedMain[1] === 't1' &&
      h.assistant.blocks[1]?.type === 'plan' &&
      (h.assistant.blocks[1] as Extract<Block, { type: 'plan' }>).steps.length === 2 &&
      h.assistant.blocks[4]?.type === 'attention' &&
      (h.assistant.blocks[4] as Extract<Block, { type: 'attention' }>).detail === 'why'
    );
  }
  if (id === 'subagent_lifecycle') {
    const h = harness();
    h.events.applyAgent(
      agentEvent({ type: 'subagent.started', agentId: 'sub1', parentToolId: 't1', title: 'First' }),
      where(1),
    );
    h.events.applyAgent(
      agentEvent({ type: 'subagent.started', agentId: 'sub1', parentToolId: 't2', title: 'Second' }),
      where(2),
    );
    const blocks = h.assistant.blocks;
    const folded =
      blocks.length === 1 &&
      blocks[0]?.type === 'subagent' &&
      blocks[0].status === 'running' &&
      blocks[0].parentToolId === 't2' &&
      blocks[0].title === 'Second';
    const h2 = harness({
      messages: [
        msg('m1', 1, 'assistant', [
          { type: 'subagent', agentId: 'sub1', status: 'running' },
          { type: 'text', text: 'x' },
        ]),
        msg('m2', 2, 'assistant', [{ type: 'subagent', agentId: 'sub2', status: 'running' }]),
      ],
    });
    h2.events.applyAgent(
      agentEvent({ type: 'subagent.finished', agentId: 'sub1', status: 'failed' }),
      where(3),
    );
    const first = h2.messages[0]?.blocks[0];
    const second = h2.messages[1]?.blocks[0];
    return (
      folded &&
      h2.touchedMessages.length === 1 &&
      h2.touchedBlocks.length === 1 &&
      first?.type === 'subagent' &&
      first.status === 'failed' &&
      second?.type === 'subagent' &&
      second.status === 'running'
    );
  }
  if (id === 'task_lifecycle') {
    const h = harness();
    h.events.applyAgent(
      agentEvent({ type: 'task.started', taskId: 'task1', title: 'Sleep', kind: 'shell' }),
      where(1),
    );
    h.events.applyAgent(agentEvent({ type: 'task.updated', taskId: 'task1', output: 'a' }), where(2));
    h.events.applyAgent(
      agentEvent({ type: 'task.updated', taskId: 'task1', output: 'b', title: 'Sleep2' }),
      where(3),
    );
    h.events.applyAgent(agentEvent({ type: 'task.updated', taskId: 'missing', output: 'x' }), where(4));
    const block = h.assistant.blocks[0];
    const started =
      block?.type === 'task' &&
      block.taskId === 'task1' &&
      block.status === 'running' &&
      block.title === 'Sleep2' &&
      block.output === 'ab' &&
      block.kind === 'shell';
    const h2 = harness({
      messages: [
        msg('m1', 1, 'assistant', [{ type: 'task', taskId: 'task1', status: 'running' }]),
        msg('m2', 2, 'assistant', [{ type: 'task', taskId: 'task2', status: 'running' }]),
      ],
    });
    h2.events.applyAgent(agentEvent({ type: 'task.finished', taskId: 'task1', status: 'ok' }), where(5));
    const done = h2.messages[0]?.blocks[0];
    const other = h2.messages[1]?.blocks[0];
    const h3 = harness({
      messages: [msg('m1', 1, 'assistant', [{ type: 'task', taskId: 'task9', status: 'ok' }])],
    });
    h3.events.applyAgent(agentEvent({ type: 'task.finished', taskId: 'task9', status: 'failed' }), where(6));
    return (
      started &&
      done?.type === 'task' &&
      done.status === 'ok' &&
      other?.type === 'task' &&
      other.status === 'running' &&
      h3.messages[0]?.blocks[0]?.type === 'task' &&
      (h3.messages[0]?.blocks[0] as Extract<Block, { type: 'task' }> | undefined)?.status === 'failed'
    );
  }
  if (id === 'compaction_lifecycle') {
    const assistantMessage = msg('a1', 1, 'assistant', []);
    const h = harness({ messages: [assistantMessage] });
    h.events.applyAgent(agentEvent({ type: 'compaction', status: 'started', tokensBefore: 100 }), where(1));
    const started = h.assistant.blocks[0];
    const startedOk =
      started?.type === 'compaction' && started.status === 'started' && started.tokensBefore === 100;
    h.events.applyAgent(agentEvent({ type: 'usage', inputTokens: 1 }), where(2));
    h.assistant.blocks.push({ type: 'text', text: 'after' });
    const blockIndex = h.assistant.blocks.findIndex((block) => block.type === 'compaction');
    const opened = h.assistant.blocks[blockIndex] as Extract<Block, { type: 'compaction' }>;
    const harnessAsState = h as unknown as {
      compaction: { message: Message; index: number; blockIndex: number; block: TimerBlock } | undefined;
    };
    type TimerBlock = Extract<Block, { type: 'compaction' }>;
    harnessAsState.compaction = {
      message: h.assistant,
      index: 0,
      blockIndex,
      block: opened,
    };
    h.events.applyAgent(
      agentEvent({
        type: 'compaction',
        status: 'completed',
        tokensBefore: 100,
        tokensAfter: 20,
      }),
      where(3),
    );
    const reordered = h.assistant.blocks[h.assistant.blocks.length - 1];
    // openCompaction is supplied by the harness; without an open block the outcome appends a new one
    const h2 = harness();
    h2.events.applyAgent(agentEvent({ type: 'compaction', status: 'failed', tokensBefore: 7 }), where(4));
    return (
      startedOk &&
      reordered?.type === 'compaction' &&
      reordered.status === 'completed' &&
      reordered.tokensBefore === 100 &&
      reordered.tokensAfter === 20 &&
      h.assistant.blocks[0]?.type === 'text' &&
      h.assistant.blocks.length === 2 &&
      h2.assistant.blocks.length === 1 &&
      h2.assistant.blocks[0]?.type === 'compaction' &&
      (h2.assistant.blocks[0] as Extract<Block, { type: 'compaction' }>).status === 'failed' &&
      (h2.assistant.blocks[0] as Extract<Block, { type: 'compaction' }>).tokensBefore === 7
    );
  }
  return false;
};

export const checkFoldEventsCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const foldEventsCasesHold = () => lastCase === 'none' || caseHolds;
