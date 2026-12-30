/**
 * Authenticated loopback HTTP JSON-RPC server exposing a `Dirijen` runtime
 * instance as a standalone headless daemon.
 */
import { processStartId, randomHexToken, resolveAbsPath, startLoopbackRpcServer } from '@dirijen/platform';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  type AttentionOutcome,
  type CreateSession,
  type Dirijen,
  isRecord,
  type Prompt,
  type PromptOpts,
} from '@dirijen/protocol';
import {
  readRuntimeDaemonDescriptor,
  readRuntimeDaemonToken,
  runtimeDaemonPath,
  runtimeDaemonTokenPath,
  unlinkDaemonFileIfOwned,
  writeSecureDaemonFile,
} from './descriptor.ts';
import {
  RUNTIME_DAEMON_PROTOCOL_VERSION,
  type RuntimeDaemonDescriptor,
  type RuntimeDaemonHandle,
} from './types.ts';

export interface StartRuntimeDaemonOptions {
  readonly dirijen: Dirijen;
  readonly stateDir: string;
  readonly cwd?: string;
  readonly host?: string;
  readonly port?: number;
  readonly onStopRequested?: () => void;
  readonly now?: () => number;
  readonly fs?: FileSystem;
}

interface DispatchContext {
  readonly dirijen: Dirijen;
  readonly stateDir: string;
  readonly startedAt: number;
  readonly onStopRequested?: () => void;
}

type RpcHandler = (params: Record<string, unknown>, ctx: DispatchContext) => Promise<unknown>;

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`missing string param "${key}"`);
  }
  return value;
}

function requireRecord(params: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = params[key];
  if (!isRecord(value)) throw new Error(`missing object param "${key}"`);
  return value;
}

function parseCreateSession(raw: Record<string, unknown>): CreateSession {
  const adapterId = requireString(raw, 'adapterId');
  const cwd = requireString(raw, 'cwd');
  const title = raw['title'];
  const model = raw['model'];
  return {
    adapterId,
    cwd,
    ...(typeof title === 'string' ? { title } : {}),
    ...(typeof model === 'string' ? { model } : {}),
  };
}

function parsePromptValue(raw: Record<string, unknown>): { prompt: Prompt | string; opts?: PromptOpts } {
  const promptRaw = raw['prompt'];
  const prompt: Prompt | string =
    typeof promptRaw === 'string'
      ? promptRaw
      : isRecord(promptRaw) && typeof promptRaw['text'] === 'string'
        ? { text: promptRaw['text'] }
        : typeof raw['text'] === 'string'
          ? { text: raw['text'] }
          : (() => {
              throw new Error('missing prompt string or { text }');
            })();
  const optsRaw = raw['opts'];
  const opts = isRecord(optsRaw) ? (optsRaw as PromptOpts) : undefined;
  return opts !== undefined ? { prompt, opts } : { prompt };
}

const OUTCOME_PARSERS: Readonly<Record<string, (raw: Record<string, unknown>) => AttentionOutcome>> = {
  selected: (raw) => ({ type: 'selected', optionId: requireString(raw, 'optionId') }),
  answers: (raw) => ({
    type: 'answers',
    values: isRecord(raw['values']) ? (raw['values'] as Record<string, string | string[]>) : {},
  }),
  submitted: (raw) => ({
    type: 'submitted',
    values: isRecord(raw['values']) ? raw['values'] : {},
  }),
  approved: (raw) => ('input' in raw ? { type: 'approved', input: raw['input'] } : { type: 'approved' }),
  rejected: () => ({ type: 'rejected' }),
  cancelled: () => ({ type: 'cancelled' }),
  timed_out: () => ({ type: 'timed_out' }),
  deferred: () => ({ type: 'deferred' }),
};

function parseAttentionOutcome(raw: Record<string, unknown>): AttentionOutcome {
  const type = requireString(raw, 'type');
  const parser = OUTCOME_PARSERS[type];
  if (parser === undefined) throw new Error(`invalid attention outcome type "${type}"`);
  return parser(raw);
}

const RPC_HANDLERS: Readonly<Record<string, RpcHandler>> = {
  ping: async () => ({ ok: true, version: RUNTIME_DAEMON_PROTOCOL_VERSION, pid: process.pid }),
  'runtime.status': async (_params, ctx) => {
    const [sessions, pending] = await Promise.all([
      ctx.dirijen.sessions.list(),
      ctx.dirijen.attention.list(),
    ]);
    return {
      version: RUNTIME_DAEMON_PROTOCOL_VERSION,
      pid: process.pid,
      startedAt: ctx.startedAt,
      sessionCount: sessions.length,
      pendingAttentionCount: pending.length,
      stateDir: ctx.stateDir,
    };
  },
  'sessions.list': (_params, ctx) => ctx.dirijen.sessions.list(),
  'sessions.get': (params, ctx) => ctx.dirijen.sessions.get(requireString(params, 'sessionId')),
  'sessions.create': (params, ctx) =>
    ctx.dirijen.sessions.create(parseCreateSession(requireRecord(params, 'input'))),
  'sessions.prompt': (params, ctx) => {
    const parsed = parsePromptValue(requireRecord(params, 'input'));
    return ctx.dirijen.sessions.prompt(requireString(params, 'sessionId'), parsed.prompt, parsed.opts);
  },
  'sessions.abort': (params, ctx) => ctx.dirijen.sessions.interrupt(requireString(params, 'sessionId')),
  'sessions.close': (params, ctx) => ctx.dirijen.sessions.close(requireString(params, 'sessionId')),
  'attention.pending': (params, ctx) => {
    const sessionId = params['sessionId'];
    return ctx.dirijen.attention.list(typeof sessionId === 'string' ? { sessionId } : undefined);
  },
  'attention.answer': (params, ctx) => {
    const generation = params['generation'];
    if (typeof generation !== 'number' || !Number.isInteger(generation)) {
      throw new Error('missing integer param "generation"');
    }
    return ctx.dirijen.attention.answer(
      requireString(params, 'sessionId'),
      requireString(params, 'requestId'),
      generation,
      parseAttentionOutcome(requireRecord(params, 'outcome')),
    );
  },
  'daemon.stop': async (_params, ctx) => {
    if (ctx.onStopRequested !== undefined) setImmediate(ctx.onStopRequested);
    return { stopping: true };
  },
};

export async function startRuntimeDaemon(options: StartRuntimeDaemonOptions): Promise<RuntimeDaemonHandle> {
  const stateDir = resolveAbsPath(options.stateDir);
  const token = randomHexToken(32);
  const startedAt = (options.now ?? Date.now)();
  const startId = processStartId(process.pid);
  const dispatchCtx: DispatchContext = {
    dirijen: options.dirijen,
    stateDir,
    startedAt,
    ...(options.onStopRequested !== undefined ? { onStopRequested: options.onStopRequested } : {}),
  };

  const rpc = await startLoopbackRpcServer({
    ...(options.host !== undefined ? { host: options.host } : {}),
    ...(options.port !== undefined ? { port: options.port } : {}),
    token,
    onRpc: async ({ method, params }) => {
      const handler = RPC_HANDLERS[method];
      if (handler === undefined) throw new Error(`unknown method "${method}"`);
      return handler(params, dispatchCtx);
    },
  });

  const descriptor: RuntimeDaemonDescriptor = {
    version: RUNTIME_DAEMON_PROTOCOL_VERSION,
    pid: process.pid,
    ...(startId !== undefined ? { startId } : {}),
    endpoint: rpc.endpoint,
    transport: 'http',
    stateDir,
    startedAt,
    ...(options.cwd !== undefined ? { cwd: resolveAbsPath(options.cwd) } : {}),
  };

  const fs = options.fs ?? nodeFileSystem;
  const descPath = runtimeDaemonPath(stateDir);
  const tokenPath = runtimeDaemonTokenPath(stateDir);
  await writeSecureDaemonFile(tokenPath, `${token}\n`, fs);
  await writeSecureDaemonFile(descPath, `${JSON.stringify(descriptor, null, 2)}\n`, fs);

  let closed = false;
  return {
    descriptor,
    token,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await unlinkDaemonFileIfOwned(
        descPath,
        async () => {
          const current = await readRuntimeDaemonDescriptor(stateDir, fs);
          return (
            current !== null && current.pid === descriptor.pid && current.endpoint === descriptor.endpoint
          );
        },
        fs,
      );
      await unlinkDaemonFileIfOwned(
        tokenPath,
        async () => (await readRuntimeDaemonToken(stateDir, fs)) === token,
        fs,
      );
      await rpc.close();
    },
  };
}
