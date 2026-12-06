/**
 * Codex over its app server — one long-lived thread per session (the G1 path).
 *
 * `codex app-server` speaks JSON-RPC over stdio (see `rpc.ts`). A session is one
 * server process with one thread: each turn is `turn/start`, and the turn's events
 * arrive as notifications until `turn/completed`. Steer, interrupt, compaction and
 * rollback are requests on that same thread, so none of them restarts anything.
 *
 * Verified against `codex-cli 0.162.1`: the generated protocol bindings
 * (`codex app-server generate-ts`), and a live `initialize` / `thread/list` /
 * `model/list` round trip. Everything here is this CLI's vocabulary, and it stays in
 * this package.
 */
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type AttentionOutcome,
  type AttentionRequestDraft,
  type CoreCtx,
  createCtx,
  DirijenError,
  defineAdapter,
  type McpServerStatus,
  type Model,
  mergeMcpStatus,
  type NativeSessionInfo,
  type RunOptions,
  type SessionLaunch,
  type ToolKind,
} from '@dirijen/core/adapter';
import { get, num, probeWith, str } from '@dirijen/exec';
import { applyMcpStartupUpdate, listCodexMcpServers, mcpStatusesFromListResponse } from './codex-mcp.ts';
import { type RpcClient, type RpcServerRequest, startRpc } from './rpc.ts';

/** The command that starts the server. Overridable, so tests can run a stand-in. */
export const APP_SERVER_ARGV = ['codex', 'app-server'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** The four answers a command or file approval accepts, in the server's own words. */
type Decision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

/** Our outcome -> the server's decision. Anything unclear is a refusal, never an approval. */
export function decisionFor(outcome: AttentionOutcome): Decision {
  if (outcome.type === 'selected') {
    const chosen = outcome.optionId;
    if (chosen === 'accept' || chosen === 'acceptForSession' || chosen === 'decline' || chosen === 'cancel') {
      return chosen;
    }
    return 'decline';
  }
  if (outcome.type === 'approved') return 'accept';
  if (outcome.type === 'cancelled' || outcome.type === 'timed_out') return 'cancel';
  return 'decline';
}

const APPROVAL_OPTIONS = [
  { id: 'accept', label: 'Allow once', kind: 'allow_once' as const, severity: 'normal' as const },
  {
    id: 'acceptForSession',
    label: 'Allow for this session',
    kind: 'allow_session' as const,
    severity: 'normal' as const,
  },
  { id: 'decline', label: 'Decline', kind: 'reject_once' as const, severity: 'dangerous' as const },
  { id: 'cancel', label: 'Cancel the turn', kind: 'other' as const, severity: 'dangerous' as const },
];

/** A server approval request -> an attention draft, or `null` for a request we do not model. */
export function approvalDraft(request: RpcServerRequest): AttentionRequestDraft | null {
  const params = asRecord(request.params);
  if (request.method === 'item/commandExecution/requestApproval') {
    const command = str(params.command);
    const reason = str(params.reason);
    return {
      kind: 'permission',
      behaviour: 'blocking',
      title: 'Run a command?',
      ...(command || reason ? { detail: [command, reason].filter(Boolean).join('\n') } : {}),
      options: APPROVAL_OPTIONS,
      canDefer: false,
      meta: { tool: 'shell', ...(command === undefined ? {} : { command }) },
      native: { requestId: request.id },
    };
  }
  if (request.method === 'item/fileChange/requestApproval') {
    const reason = str(params.reason);
    return {
      kind: 'permission',
      behaviour: 'blocking',
      title: 'Apply file changes?',
      ...(reason === undefined ? {} : { detail: reason }),
      options: APPROVAL_OPTIONS,
      canDefer: false,
      meta: { tool: 'apply_patch' },
      native: { requestId: request.id },
    };
  }
  return null;
}

const KIND: Record<string, 'create' | 'edit' | 'delete' | 'move'> = {
  add: 'create',
  update: 'edit',
  delete: 'delete',
};

function commandText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string').join(' ');
  }
  return '';
}

/** A thread item that just STARTED -> the tool call it opens, if it is one. */
function callFromItem(item: Record<string, unknown>): AgentEvent[] {
  const id = str(item.id) ?? '';
  switch (item.type) {
    case 'commandExecution': {
      const command = commandText(item.command);
      return [{ type: 'tool.call', id, name: 'shell', input: { command }, title: command, kind: 'execute' }];
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const locations = changes
        .map((change) => str(asRecord(change).path))
        .filter((path): path is string => path !== undefined)
        .map((path) => ({ path }));
      return [{ type: 'tool.call', id, name: 'apply_patch', kind: 'edit' as ToolKind, locations }];
    }
    case 'mcpToolCall':
      return [
        {
          type: 'tool.call',
          id,
          name: `${str(item.server) ?? 'mcp'}/${str(item.tool) ?? 'tool'}`,
          input: item.arguments,
          kind: 'other',
        },
      ];
    case 'dynamicToolCall':
      return [
        { type: 'tool.call', id, name: str(item.tool) ?? 'tool', input: item.arguments, kind: 'other' },
      ];
    case 'webSearch':
      return [
        { type: 'tool.call', id, name: 'web_search', input: { query: str(item.query) }, kind: 'search' },
      ];
    case 'collabAgentToolCall':
      return [{ type: 'subagent.started', agentId: id, title: str(item.tool) }];
    default:
      return [];
  }
}

/** A thread item that just COMPLETED -> its results, diffs and closing events. */
function closeFromItem(item: Record<string, unknown>): AgentEvent[] {
  const id = str(item.id) ?? '';
  switch (item.type) {
    case 'commandExecution': {
      const exitCode = num(item.exitCode);
      const status =
        item.status === 'declined'
          ? 'declined'
          : item.status === 'failed' || (exitCode !== undefined && exitCode !== 0)
            ? 'failed'
            : 'ok';
      return [
        {
          type: 'tool.result',
          id,
          status,
          result: { exitCode, output: str(item.aggregatedOutput) },
        },
      ];
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const diffs: AgentEvent[] = changes.map((raw) => {
        const change = asRecord(raw);
        const kind = str(asRecord(change.kind).type) ?? 'update';
        const unified = str(change.diff);
        const path = str(change.path) ?? '';
        return {
          type: 'diff',
          toolId: id,
          path,
          change: KIND[kind] ?? 'edit',
          ...(unified === undefined ? {} : { unified }),
        };
      });
      const status = item.status === 'declined' ? 'declined' : item.status === 'failed' ? 'failed' : 'ok';
      const errDetail = item.error ?? str(item.reason) ?? undefined;
      return [
        ...diffs,
        {
          type: 'tool.result',
          id,
          status,
          ...(errDetail !== undefined ? { result: errDetail } : {}),
        },
      ];
    }
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const failed = item.error !== null && item.error !== undefined;
      const result = item.result ?? item.contentItems ?? (failed ? item.error : undefined);
      return [
        {
          type: 'tool.result',
          id,
          status: failed || item.success === false ? 'failed' : 'ok',
          result,
        },
      ];
    }
    case 'webSearch':
      return [{ type: 'tool.result', id, status: 'ok' }];
    case 'collabAgentToolCall':
      return [{ type: 'subagent.finished', agentId: id, status: item.status === 'failed' ? 'failed' : 'ok' }];
    default:
      return [];
  }
}

/**
 * The server sometimes wraps the provider's own error body in a JSON string; the
 * human message is inside it. Unwrap it when it is, otherwise keep the text as it is.
 */
function plainMessage(raw: unknown): string {
  const text = str(raw) ?? 'the harness reported an error';
  if (!text.startsWith('{')) return text;
  try {
    const body = asRecord(JSON.parse(text));
    return str(asRecord(body.error).message) ?? str(body.message) ?? text;
  } catch {
    return text;
  }
}

const FAILURE_CLASS = (text: string): 'usage_limit' | 'auth' | 'provider_error' => {
  if (/usage|quota|limit/i.test(text)) return 'usage_limit';
  if (/auth|unauthori|login/i.test(text)) return 'auth';
  return 'provider_error';
};

/**
 * One server notification -> the events it means, for the thread we opened. Pure, so
 * the whole mapping is testable without a process. Notifications the protocol has but
 * we do not model become `raw`, never dropped.
 */
export function eventsFromNotification(method: string, params: unknown): AgentEvent[] {
  const p = asRecord(params);
  switch (method) {
    case 'turn/started':
      return [{ type: 'turn.started', turnId: str(asRecord(p.turn).id) }];
    case 'turn/completed': {
      const status = str(asRecord(p.turn).status);
      const stopReason =
        status === 'completed' ? 'end_turn' : status === 'interrupted' ? 'cancelled' : 'error';
      return [{ type: 'turn.completed', stopReason }];
    }
    case 'item/agentMessage/delta':
      return [{ type: 'text.delta', text: str(p.delta) ?? '' }];
    case 'item/reasoning/textDelta':
    case 'item/reasoning/summaryTextDelta':
      return [{ type: 'thinking.delta', text: str(p.delta) ?? '' }];
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta':
      return [{ type: 'tool.progress', id: str(p.itemId) ?? '', output: str(p.delta) ?? '' }];
    case 'item/started':
      return callFromItem(asRecord(p.item));
    case 'item/completed':
      return closeFromItem(asRecord(p.item));
    case 'thread/tokenUsage/updated': {
      const usage = asRecord(p.tokenUsage);
      const last = asRecord(usage.last);
      return [
        {
          type: 'usage',
          inputTokens: num(last.inputTokens),
          outputTokens: num(last.outputTokens),
          cachedInputTokens: num(last.cachedInputTokens),
          contextTokens: num(asRecord(usage.total).totalTokens),
          contextWindow: num(usage.modelContextWindow),
        },
      ];
    }
    case 'thread/compacted':
      return [{ type: 'compaction', status: 'completed' }];
    case 'thread/name/updated': {
      const title = str(p.threadName);
      return title ? [{ type: 'session.info', title }] : [];
    }
    case 'error': {
      const message = plainMessage(asRecord(p.error).message);
      if (p.willRetry === true) {
        return [{ type: 'retry', attempt: 1, reason: message, willRetry: true }];
      }
      // Non-fatal: the turn's own `turn/completed` decides how it ends.
      return [{ type: 'error', message, failureClass: FAILURE_CLASS(message) }];
    }
    case 'warning':
    case 'configWarning':
    case 'deprecationNotice': {
      const message = str(p.message) ?? str(p.summary);
      return message ? [{ type: 'notice', level: 'warning', message }] : [];
    }
    case 'account/rateLimits/updated': {
      const used = num(get(p, 'rateLimits', 'primary', 'usedPercent'));
      if (used === undefined) return [];
      return [
        {
          type: 'rate_limit',
          status: used >= 100 ? 'rejected' : used >= 90 ? 'warning' : 'allowed',
          usedPercent: used,
        },
      ];
    }
    default:
      return [];
  }
}

/** Thread-scoped notifications this session cares about (everything else is another thread's). */
const threadOf = (params: unknown): string | undefined => str(asRecord(params).threadId);

/**
 * Notifications that carry no conversation content and need no event: their absence
 * from the mapping is deliberate, so they are not reported as `raw`.
 */
const SILENT = new Set([
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryPartAdded',
  'thread/status/changed',
  'serverRequest/resolved',
  'rawResponseItem/completed',
  'rawResponse/completed',
  'hook/started',
  'hook/completed',
]);

export interface AppServerOptions {
  /** The command that starts the server. Default: `codex app-server`. */
  argv?: string[];
}

/** Open one app server, run `initialize`, and hand back its client. */
async function connect(
  ctx: CoreCtx,
  argv: string[],
  cwd?: string,
  env?: Record<string, string>,
): Promise<RpcClient> {
  const rpc = startRpc(ctx, argv, { cwd, env });
  await rpc.request('initialize', {
    clientInfo: { name: 'dirijen', title: 'Dirijen', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  rpc.notify('initialized');
  return rpc;
}

/**
 * Open a long-lived session: one app server, one thread. The thread is started, resumed
 * or forked, as the launch says, and its id is the harness's id for the conversation.
 */
async function openThread(ctx: CoreCtx, argv: string[], launch: SessionLaunch): Promise<AgentSession> {
  const rpc = await connect(ctx, argv, launch.cwd, launch.env);
  const threadParams = { cwd: launch.cwd, ...(launch.model ? { model: launch.model } : {}) };
  let thread: unknown;
  try {
    if (launch.fork) {
      thread = await rpc.request('thread/fork', { threadId: launch.fork, ...threadParams });
    } else if (launch.resume) {
      thread = await rpc.request('thread/resume', { threadId: launch.resume, ...threadParams });
    } else {
      thread = await rpc.request('thread/start', threadParams);
    }
  } catch (error) {
    await rpc.close();
    throw error;
  }
  const threadId = str(asRecord(asRecord(thread).thread).id);
  if (!threadId) {
    await rpc.close();
    throw new DirijenError('INVALID_STATE', 'the app server did not return a thread id');
  }

  // Events from every turn of this thread, in order. A turn's `send` drains them.
  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  const emit = (event: AgentEvent): void => {
    queue.push(event);
    const resume = wake;
    wake = null;
    resume?.();
  };
  // The exit code once the server has died. A consumer waiting between turns
  // (compaction) has no active turn to end, so it needs the exit itself to fail on.
  let exitCode: number | undefined;
  const next = async (): Promise<AgentEvent> => {
    for (;;) {
      const event = queue.shift();
      if (event) return event;
      // Nothing more will ever be emitted: fail rather than wait forever.
      if (exitCode !== undefined) {
        throw new DirijenError('INVALID_STATE', `codex app-server exited with ${exitCode}`);
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };

  // The attention channel and turn id of the turn running now, if any.
  let attention: RunOptions['attention'] | undefined;
  let activeTurn: string | undefined;
  let turnErrorSeen = false;
  let announced = false;
  let currentMcp: McpServerStatus[] = [];

  const fetchLiveMcp = async (timeoutMs = 2_000): Promise<McpServerStatus[]> => {
    try {
      const response = await Promise.race([
        rpc.request('mcpServerStatus/list', { detail: 'toolsAndAuthOnly' }),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs)),
      ]);
      if (response !== undefined) {
        currentMcp = mergeMcpStatus(currentMcp, mcpStatusesFromListResponse(response));
      }
    } catch {
      /* app-server versions without mcpServerStatus/list degrade gracefully */
    }
    return currentMcp;
  };

  rpc.onNotification(({ method, params }) => {
    if (method === 'mcpServer/startupStatus/updated') {
      const noteThread = threadOf(params);
      if (noteThread && noteThread !== threadId) return;
      const nextMcp = applyMcpStartupUpdate(currentMcp, params);
      if (nextMcp) {
        currentMcp = nextMcp;
        emit({ type: 'mcp.servers', servers: nextMcp });
      }
      return;
    }
    if (threadOf(params) !== threadId) return;
    const events = eventsFromNotification(method, params);
    // A failed turn is reported once: if an error notification already said why, the
    // turn's own end adds nothing; if none did, its error is the reason.
    if (
      method === 'turn/completed' &&
      str(asRecord(asRecord(params).turn).status) === 'failed' &&
      !turnErrorSeen
    ) {
      emit({
        type: 'error',
        message: str(asRecord(asRecord(asRecord(params).turn).error).message) ?? 'the turn failed',
        failureClass: 'provider_error',
      });
    }
    if (events.some((event) => event.type === 'error')) turnErrorSeen = true;
    if (events.length === 0 && !SILENT.has(method)) {
      // Known to the protocol, not to this mapping: keep it, never drop it.
      emit({ type: 'raw', transport: 'app-server', payload: { method, params } });
      return;
    }
    for (const event of events) emit(event);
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
    exitCode = code;
    // The server died: tell a waiting turn, so it ends rather than hangs.
    if (activeTurn !== undefined) {
      emit({
        type: 'error',
        message: `codex app-server exited with ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      emit({ type: 'turn.completed', stopReason: 'error' });
    }
    // No turn was running (compaction runs between turns): wake the waiting consumer
    // so `next()` sees the exit and throws instead of hanging forever.
    wake?.();
  });

  const session: AgentSession = {
    nativeId: threadId,

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      attention = turn.attention;
      const started = await rpc.request<{ turn: { id: string } }>('turn/start', {
        threadId,
        input: [{ type: 'text', text: turn.prompt, text_elements: [] }],
        ...(turn.model ? { model: turn.model } : {}),
      });
      activeTurn = started.turn.id;
      turnErrorSeen = false;
      if (!announced) {
        announced = true;
        yield { type: 'session.started', sessionId: threadId, ...(turn.model ? { model: turn.model } : {}) };
        const liveMcp = await fetchLiveMcp(500);
        if (liveMcp.length > 0) {
          yield { type: 'mcp.servers', servers: liveMcp };
        }
      }
      for (;;) {
        const event = await next();
        yield event;
        if (event.type === 'turn.completed') {
          activeTurn = undefined;
          attention = undefined;
          return;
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
      yield { type: 'compaction', status: 'started' };
      await rpc.request('thread/compact/start', { threadId });
      for (;;) {
        const event = await next();
        if (event.type === 'compaction' && event.status !== 'started') {
          yield event;
          return;
        }
      }
    },

    async rollback(target) {
      await rpc.request('thread/revert', { threadId, beforeTurnId: target.nativeTurnId ?? target.turnId });
    },

    async mcpServers() {
      return fetchLiveMcp();
    },

    async close() {
      await rpc.close();
    },
  };
  return session;
}

/** Sessions the app server already has, for `cwd`. A short-lived server is enough to list them. */
async function listThreads(ctx: CoreCtx, argv: string[], cwd?: string): Promise<NativeSessionInfo[]> {
  const rpc = await connect(ctx, argv, cwd);
  try {
    const page = await rpc.request<{ data?: unknown[] }>('thread/list', { limit: 100 });
    const rows = Array.isArray(page.data) ? page.data : [];
    return rows
      .map((raw) => asRecord(raw))
      .filter((row) => (cwd === undefined ? true : str(row.cwd) === cwd))
      .map((row) => {
        const updated = num(row.updatedAt);
        const title = str(row.name) ?? str(row.preview);
        return {
          nativeId: str(row.id) ?? '',
          ...(title === undefined ? {} : { title }),
          ...(str(row.cwd) === undefined ? {} : { cwd: str(row.cwd) as string }),
          ...(updated === undefined ? {} : { updatedAt: updated * 1000 }),
        };
      })
      .filter((info) => info.nativeId !== '');
  } finally {
    await rpc.close();
  }
}

async function listModels(ctx: CoreCtx, argv: string[]): Promise<Model[]> {
  const rpc = await connect(ctx, argv);
  try {
    const page = await rpc.request<{ data?: unknown[] }>('model/list', {});
    return (Array.isArray(page.data) ? page.data : [])
      .map((raw) => asRecord(raw))
      .filter((row) => row.hidden !== true)
      .map((row) => ({ id: str(row.model) ?? str(row.id) ?? '', name: str(row.displayName) }))
      .filter((model) => model.id !== '')
      .map((model) => (model.name === undefined ? { id: model.id } : { id: model.id, name: model.name }));
  } finally {
    await rpc.close();
  }
}

/**
 * The Codex wrapper. A T2 adapter: it speaks the app server's protocol itself, so
 * it does not go through the exec builder.
 */
export function createCodexAppServer(opts: AppServerOptions = {}): AgentAdapter {
  const argv = opts.argv ?? APP_SERVER_ARGV;
  const ctx = createCtx({ quiet: true });
  const auth = {
    allowed: ['api-key', 'oauth-personal'] as ('api-key' | 'oauth-personal')[],
    orchestratorConsumerOAuth: 'discouraged' as const,
    requiresUnmodifiedBinary: true,
  };

  return defineAdapter({
    id: 'codex',
    name: 'Codex',
    homepage: 'https://github.com/openai/codex',
    tier: 'T2',
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      selectModel: true,
      compact: true,
      rollback: true,
    },
    auth,
    attention: { structured: true, kinds: ['permission'], persistence: 'session' },
    probe: probeWith(
      ctx,
      {
        binary: 'codex',
        version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
        auth: { kind: 'file', path: '~/.codex/auth.json' },
      },
      auth,
    ),
    async *run(runOptions: RunOptions): AsyncIterable<AgentEvent> {
      // A one-shot run is a session that lives for one turn.
      const session = await openThread(ctx, argv, runOptions);
      try {
        yield* session.send(runOptions);
      } finally {
        await session.close();
      }
    },
    openSession: (launch: SessionLaunch) => openThread(ctx, argv, launch),
    listNativeSessions: (listOpts) => listThreads(ctx, argv, listOpts.cwd),
    listMcpServers: (listOpts) => listCodexMcpServers({ cwd: listOpts.cwd, env: listOpts.env }),
    models: () => listModels(ctx, argv),
  });
}
