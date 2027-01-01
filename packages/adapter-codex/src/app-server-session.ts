/**
 * Long-lived Codex app-server session lifecycle (`connect` + `openThread`).
 */

import { classifyResumeError, compactCommandInput, createEventQueue, obj, str } from '@dirijen/harness-kit';
import { errorMessage } from '@dirijen/protocol';
import {
  type AdapterCtx,
  type AgentEvent,
  type AgentSession,
  DirijenError,
  type McpServerStatus,
  mergeMcpStatus,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import { childThreadEventFor, childThreadIdsFromItem } from './app-server-collab.ts';
import {
  approvalDraft,
  backgroundTerminalEvents,
  backgroundTerminalsFromList,
  createCompactionDedupe,
  decisionFor,
  eventsFromNotification,
  SILENT_NOTIFICATIONS,
  threadOf,
} from './app-server-events.ts';
import { codexThreadMcpConfig } from './codex-app-server-pure.ts';
import { applyMcpStartupUpdate, mcpStatusesFromListResponse } from './codex-mcp.ts';
import { normalizeCodexEvent } from './codex-normalize.ts';
import { CODEX_THREAD_POLICY_BY_MODE, codexDescriptor } from './descriptor.ts';
import { type RpcClient, startRpc } from './rpc.ts';

type CompactionResult = 'completed' | 'failed' | undefined;
type CompactionStop = 'end_turn' | 'cancelled' | 'error';

function compactionStop(outcome: CompactionResult, turnStop?: string): CompactionStop {
  if (turnStop === 'cancelled') return 'cancelled';
  return outcome === 'completed' ? 'end_turn' : 'error';
}

export interface ConnectOptions {
  /** Bound each request made during connection establishment. */
  requestTimeoutMs?: number;
}

/** Open one app server, run `initialize`, and hand back its client. */
export async function connect(
  ctx: AdapterCtx,
  argv: string[],
  cwd?: string,
  env?: Record<string, string>,
  opts: ConnectOptions = {},
): Promise<RpcClient> {
  const rpc = startRpc(ctx, argv, {
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env }),
  });
  try {
    await rpc.request(
      'initialize',
      {
        clientInfo: { name: 'dirijen', title: 'Dirijen', version: codexDescriptor.version },
        capabilities: { experimentalApi: true },
      },
      { timeoutMs: opts.requestTimeoutMs ?? codexDescriptor.timeouts.setupMs },
    );
  } catch (error) {
    // Do not leak the spawned server when the handshake fails.
    await rpc.close();
    throw error;
  }
  rpc.notify('initialized');
  return rpc;
}

function codexThreadPolicy(permissionMode: string | undefined): {
  approvalPolicy?: 'untrusted' | 'on-request' | 'never';
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
} {
  if (permissionMode === undefined || !Object.hasOwn(CODEX_THREAD_POLICY_BY_MODE, permissionMode)) {
    return {};
  }
  return CODEX_THREAD_POLICY_BY_MODE[permissionMode] ?? {};
}

async function startOrResumeThread(rpc: RpcClient, launch: SessionLaunch): Promise<string> {
  const mcpServers = codexThreadMcpConfig(launch.mcpServers);
  const threadParams = {
    cwd: launch.cwd,
    ...(launch.model ? { model: launch.model } : {}),
    ...codexThreadPolicy(launch.permissionMode),
    ...(mcpServers === undefined ? {} : { config: { mcp_servers: mcpServers } }),
  };
  let thread: unknown;
  try {
    if (launch.fork) {
      thread = await rpc.request(
        'thread/fork',
        { threadId: launch.fork, ...threadParams },
        {
          timeoutMs: codexDescriptor.timeouts.setupMs,
        },
      );
    } else if (launch.resume) {
      thread = await rpc.request(
        'thread/resume',
        { threadId: launch.resume, ...threadParams },
        {
          timeoutMs: codexDescriptor.timeouts.setupMs,
        },
      );
    } else {
      thread = await rpc.request('thread/start', threadParams, {
        timeoutMs: codexDescriptor.timeouts.setupMs,
      });
    }
  } catch (error) {
    await rpc.close();
    if (launch.resume) {
      const classified = classifyResumeError(errorMessage(error), launch.resume);
      if (classified) throw classified;
    }
    throw error;
  }
  const threadId = str(obj(obj(thread)?.['thread'])?.['id']);
  if (!threadId) {
    await rpc.close();
    throw new DirijenError('INVALID_STATE', 'the app server did not return a thread id');
  }
  return threadId;
}

/**
 * Open a long-lived session: one app server, one thread. The thread is started, resumed
 * or forked, as the launch says, and its id is the harness's id for the conversation.
 */
export async function openThread(
  ctx: AdapterCtx,
  argv: string[],
  launch: SessionLaunch,
): Promise<AgentSession> {
  const rpc = await connect(ctx, argv, launch.cwd, launch.env);
  const threadId = await startOrResumeThread(rpc, launch);

  const queue = createEventQueue<AgentEvent>();
  const next = async (): Promise<AgentEvent> => {
    const event = await queue.next();
    if (!event) throw new DirijenError('INVALID_STATE', 'codex app-server event stream closed');
    return normalizeCodexEvent(event);
  };

  // The attention channel and turn id of the turn running now, if any.
  let attention: RunOptions['attention'] | undefined;
  let activeTurn: string | undefined;
  let activeTurnOwner: object | undefined;
  let turnErrorSeen = false;
  let announced = false;
  let compacting = false;
  const isRepeatedCompaction = createCompactionDedupe();
  let currentMcp: McpServerStatus[] = [];
  let knownTerminals = new Set<string>();
  const childThreads = new Set<string>();

  const reconcileBackgroundTerminals = async (): Promise<AgentEvent[]> => {
    let response: unknown;
    try {
      response = await rpc.request(
        'thread/backgroundTerminals/list',
        { threadId },
        { timeoutMs: codexDescriptor.timeouts.reconcileTerminalsMs },
      );
    } catch {
      // Older app servers may not expose background terminals; nothing to reconcile.
      return [];
    }
    const diff = backgroundTerminalEvents(knownTerminals, backgroundTerminalsFromList(response));
    knownTerminals = diff.next;
    return diff.events;
  };

  const fetchLiveMcp = async (
    timeoutMs: number = codexDescriptor.timeouts.fetchMcpMs,
  ): Promise<McpServerStatus[]> => {
    try {
      const response = await rpc.request(
        'mcpServerStatus/list',
        { detail: 'toolsAndAuthOnly', threadId },
        { timeoutMs },
      );
      currentMcp = mergeMcpStatus(currentMcp, mcpStatusesFromListResponse(response));
    } catch {
      /* app-server versions without mcpServerStatus/list or slow probes degrade gracefully */
    }
    return currentMcp;
  };

  const noteChildThreads = (params: unknown): void => {
    const item = obj(obj(params)?.['item']);
    if (!item) return;
    for (const childThread of childThreadIdsFromItem(item)) childThreads.add(childThread);
  };

  rpc.onNotification(({ method, params }) => {
    noteChildThreads(params);
    if (isRepeatedCompaction(method, params)) return;
    const turn = obj(obj(params)?.['turn']);
    const reportedTurn = str(turn?.['id']);
    // `thread/compact/start` answers with no id; the turn it opens is announced here.
    if (compacting && method === 'turn/started' && threadOf(params) === threadId) activeTurn = reportedTurn;
    if (
      method === 'turn/completed' &&
      activeTurn !== undefined &&
      reportedTurn !== undefined &&
      reportedTurn !== activeTurn
    ) {
      // A completed notification from the prior native turn must never settle
      // the consumer that is already bound to its replacement.
      return;
    }
    if (method === 'mcpServer/startupStatus/updated') {
      const noteThread = threadOf(params);
      if (noteThread && noteThread !== threadId) return;
      const nextMcp = applyMcpStartupUpdate(currentMcp, params);
      if (nextMcp) {
        currentMcp = nextMcp;
        queue.push({ type: 'mcp.servers', servers: nextMcp });
      }
      return;
    }
    const noteThread = threadOf(params);
    const childThread = noteThread !== undefined && noteThread !== threadId && childThreads.has(noteThread);
    if (noteThread !== threadId && !childThread) return;
    const events = eventsFromNotification(method, params);
    if (childThread && noteThread !== undefined) {
      // Child agent threads stream their own items on the same connection; know
      // which is which so child text/tools land in the subagent's messages and a
      // child turn end never closes the parent turn.
      for (const event of events) {
        const childEvent = childThreadEventFor(event, noteThread);
        if (childEvent !== null) queue.push(childEvent);
      }
      return;
    }
    // A failed turn is reported once: if an error notification already said why, the
    // turn's own end adds nothing; if none did, its error is the reason.
    if (method === 'turn/completed' && str(turn?.['status']) === 'failed' && !turnErrorSeen) {
      queue.push({
        type: 'error',
        message: str(obj(turn?.['error'])?.['message']) ?? 'the turn failed',
        failureClass: 'provider_error',
      });
    }
    if (events.some((event) => event.type === 'error')) turnErrorSeen = true;
    if (events.length === 0 && !SILENT_NOTIFICATIONS.has(method)) {
      // Known to the protocol, not to this mapping: keep it, never drop it.
      queue.push({ type: 'raw', transport: 'app-server', payload: { method, params } });
      return;
    }
    for (const event of events) queue.push(event);
  });

  rpc.onServerRequest((request) => {
    const draft = approvalDraft(request);
    if (!draft) {
      rpc.respondError(request.id, `dirijen does not handle the server request '${request.method}'`);
      return;
    }
    if (!attention?.onRequest) {
      rpc.respond(request.id, { decision: 'decline' });
      return;
    }
    attention.onRequest(draft).then(
      (outcome) => rpc.respond(request.id, { decision: decisionFor(outcome) }),
      () => rpc.respond(request.id, { decision: 'cancel' }),
    );
  });

  void rpc.exited.then((code) => {
    // The server died: tell a waiting turn, so it ends rather than hangs.
    if (activeTurn !== undefined) {
      queue.push({
        type: 'error',
        message: `codex app-server exited with ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      queue.push({ type: 'turn.completed', stopReason: 'error' });
    }
    // Fail after pushing so buffered turn events drain first, while an idle
    // waiter (such as compaction between turns) wakes and rejects immediately.
    queue.fail(new DirijenError('INVALID_STATE', `codex app-server exited with ${code}`));
  });

  /**
   * Compaction is a turn of its own on the app server, and its `turn/completed` must
   * be consumed here: left queued, it would end the next prompt before any reply.
   */
  async function* runCompaction(): AsyncGenerator<AgentEvent, CompactionStop> {
    yield { type: 'compaction', status: 'started' };
    compacting = true;
    turnErrorSeen = false;
    let outcome: CompactionResult;
    let turnStop: string | undefined;
    try {
      await rpc.request('thread/compact/start', { threadId });
      // A server that never announced a turn will not end one either.
      while (turnStop === undefined && (outcome === undefined || activeTurn !== undefined)) {
        const event = await next();
        if (event.type === 'turn.completed') {
          turnStop = event.stopReason;
          continue;
        }
        // Ours is already open; the server's own start would be a second one.
        const status = event.type === 'compaction' ? event.status : undefined;
        if (status === 'started') continue;
        outcome = status ?? outcome;
        yield event;
      }
    } finally {
      compacting = false;
      activeTurn = undefined;
    }
    if (outcome === undefined) yield { type: 'compaction', status: 'failed' };
    return compactionStop(outcome, turnStop);
  }

  /** `/compact` typed as a prompt. The app server would hand it to the model as text. */
  async function* compactCommandTurn(instructions: string): AsyncIterable<AgentEvent> {
    if (instructions !== '') {
      yield {
        type: 'notice',
        level: 'info',
        message: 'Codex compacts without instructions; the text after /compact was not used.',
      };
    }
    const stopReason = yield* runCompaction();
    yield { type: 'turn.completed', stopReason };
  }

  return {
    nativeId: threadId,

    async bootstrap() {
      if (announced) return [];
      announced = true;
      const events: AgentEvent[] = [
        {
          type: 'session.started',
          sessionId: threadId,
          cwd: launch.cwd,
          ...(launch.model ? { model: launch.model } : {}),
        },
      ];
      const liveMcp = await fetchLiveMcp(codexDescriptor.timeouts.bootstrapMcpMs);
      if (liveMcp.length > 0) {
        events.push({ type: 'mcp.servers', servers: liveMcp });
      }
      events.push(...(await reconcileBackgroundTerminals()));
      return events.map(normalizeCodexEvent);
    },

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      if (activeTurnOwner !== undefined) {
        throw new DirijenError('INVALID_STATE', 'another turn is already running on this session');
      }
      const compactInput = turn.attachments?.length ? undefined : compactCommandInput(turn.prompt);
      if (compactInput !== undefined) {
        yield* compactCommandTurn(compactInput);
        return;
      }
      const owner = {};
      activeTurnOwner = owner;
      attention = turn.attention;
      let completed = false;
      try {
        const started = await rpc.request<{ turn: { id: string } }>(
          'turn/start',
          {
            threadId,
            input: [{ type: 'text', text: turn.prompt, text_elements: [] }],
            ...(turn.model ? { model: turn.model } : {}),
          },
          {
            timeoutMs: codexDescriptor.timeouts.setupMs,
            ...(turn.signal !== undefined ? { signal: turn.signal } : {}),
          },
        );
        activeTurn = started.turn.id;
        turnErrorSeen = false;
        if (!announced) {
          announced = true;
          yield {
            type: 'session.started',
            sessionId: threadId,
            ...(turn.model ? { model: turn.model } : {}),
          };
          const liveMcp = await fetchLiveMcp(codexDescriptor.timeouts.bootstrapMcpMs);
          if (liveMcp.length > 0) {
            yield { type: 'mcp.servers', servers: liveMcp };
          }
        }
        for (;;) {
          const event = await next();
          if (event.type === 'turn.completed') {
            for (const extra of await reconcileBackgroundTerminals()) yield normalizeCodexEvent(extra);
          }
          if (event.type === 'turn.completed') completed = true;
          yield event;
          if (event.type === 'turn.completed') return;
        }
      } finally {
        // Only this owner may cancel its native turn or clear its attention.
        if (activeTurnOwner === owner) {
          const unfinished = activeTurn;
          activeTurn = undefined;
          attention = undefined;
          activeTurnOwner = undefined;
          if (!completed && unfinished !== undefined) {
            await rpc
              .request(
                'turn/interrupt',
                { threadId, turnId: unfinished },
                { timeoutMs: codexDescriptor.timeouts.setupMs },
              )
              .catch(() => undefined);
          }
        }
      }
    },

    async interrupt() {
      if (activeTurn === undefined) return;
      await rpc.request('turn/interrupt', { threadId, turnId: activeTurn });
    },

    async steer(text: string) {
      if (activeTurn === undefined) throw new DirijenError('INVALID_STATE', 'no turn is running to steer');
      await rpc.request('turn/steer', {
        threadId,
        expectedTurnId: activeTurn,
        input: [{ type: 'text', text, text_elements: [] }],
      });
    },

    // The model is sent with each turn, so a change applies to the next one.
    async setModel() {},

    async *compact(): AsyncIterable<AgentEvent> {
      yield* runCompaction();
    },

    async rollback(target) {
      await rpc.request('thread/revert', { threadId, beforeTurnId: target.nativeTurnId ?? target.turnId });
    },

    async stopTask(taskId: string) {
      const response = await rpc.request(
        'thread/backgroundTerminals/terminate',
        { threadId, processId: taskId },
        { timeoutMs: codexDescriptor.timeouts.stopTaskMs },
      );
      if (obj(response)?.['terminated'] !== true) {
        throw new DirijenError('INVALID_STATE', `codex could not stop background terminal '${taskId}'`);
      }
      knownTerminals.delete(taskId);
      queue.push({ type: 'task.finished', taskId, status: 'cancelled' });
    },

    async mcpServers() {
      return fetchLiveMcp();
    },

    async close() {
      await rpc.close();
    },
  };
}
