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

import { loginWith, num, obj, permissionModesFrom, probeWith, str } from '@dirijen/exec';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AgentAdapter,
  type AgentEvent,
  defineAdapter,
  type Model,
  type NativeHistoryRequest,
  type NativeSessionInfo,
  type QuotaWindow,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import { quotaWindowsFromSnapshot } from './app-server-events.ts';
import { connect, openThread } from './app-server-session.ts';
import { CODEX_PROBE_AUTH, listCodexCommands } from './codex.ts';
import { readCodexHistory } from './codex-history.ts';
import { createCodexIntegrationMethods, listCodexMcpServers } from './codex-mcp.ts';

export {
  approvalDraft,
  decisionFor,
  eventsFromNotification,
  quotaWindowsFromSnapshot,
} from './app-server-events.ts';

/** The command that starts the server. Overridable, so tests can run a stand-in. */
export const APP_SERVER_ARGV = ['codex', 'app-server'];

export interface AppServerOptions {
  /** The command that starts the server. Default: `codex app-server`. */
  argv?: string[];
  /** Override the `AdapterCtx` used for spawning and filesystem probes. */
  ctx?: AdapterCtx;
}

/** Sessions the app server already has, for `cwd`. A short-lived server is enough to list them. */
async function listThreads(
  ctx: AdapterCtx,
  argv: string[],
  cwd?: string,
  env?: Record<string, string>,
): Promise<NativeSessionInfo[]> {
  const rpc = await connect(ctx, argv, cwd, env);
  try {
    const page = await rpc.request<{ data?: unknown[] }>('thread/list', { limit: 100 });
    const rows = Array.isArray(page.data) ? page.data : [];
    return rows
      .map((raw) => obj(raw) ?? {})
      .filter((row) => (cwd === undefined ? true : str(row['cwd']) === cwd))
      .map((row) => {
        const updated = num(row['updatedAt']);
        const title = str(row['name']) ?? str(row['preview']);
        return {
          nativeId: str(row['id']) ?? '',
          ...(title === undefined ? {} : { title }),
          ...(str(row['cwd']) === undefined ? {} : { cwd: str(row['cwd']) as string }),
          ...(updated === undefined ? {} : { updatedAt: updated * 1000 }),
        };
      })
      .filter((info) => info.nativeId !== '');
  } finally {
    await rpc.close();
  }
}

/**
 * Quota usage without a turn: a short-lived app server answers
 * `account/rateLimits/read` from the account snapshot — the same windows a
 * turn's `account/rateLimits/updated` notification carries.
 */
async function readQuota(
  ctx: AdapterCtx,
  argv: string[],
  env?: Record<string, string>,
): Promise<QuotaWindow[]> {
  const rpc = await connect(ctx, argv, undefined, env);
  try {
    const page = await rpc.request<{ rateLimits?: unknown }>('account/rateLimits/read', {});
    return quotaWindowsFromSnapshot(page.rateLimits);
  } finally {
    await rpc.close();
  }
}

async function listModels(ctx: AdapterCtx, argv: string[], env?: Record<string, string>): Promise<Model[]> {
  const rpc = await connect(ctx, argv, undefined, env);
  try {
    const page = await rpc.request<{ data?: unknown[] }>('model/list', {});
    return (Array.isArray(page.data) ? page.data : [])
      .map((raw) => obj(raw) ?? {})
      .filter((row) => row['hidden'] !== true)
      .map((row) => ({ id: str(row['model']) ?? str(row['id']) ?? '', name: str(row['displayName']) }))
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
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const auth = {
    allowed: ['api-key', 'oauth-personal'] as ('api-key' | 'oauth-personal')[],
    orchestratorConsumerOAuth: 'discouraged' as const,
    requiresUnmodifiedBinary: true,
  };

  const login = loginWith(ctx, { argv: [argv[0] ?? 'codex', 'login'] });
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
      modes: true,
      commands: true,
      compact: true,
      rollback: true,
      login: true,
    },
    permissionModes: () =>
      permissionModesFrom({
        ask: 'read-only',
        'accept-edits': 'workspace-write',
        bypass: 'danger-full-access',
      }),
    auth,
    attention: { structured: true, kinds: ['permission'], persistence: 'session' },
    probe: probeWith(
      ctx,
      {
        binary: argv[0] ?? 'codex',
        version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
        auth: CODEX_PROBE_AUTH,
      },
      auth,
    ),
    ...(login === undefined ? {} : { login }),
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
    listNativeSessions: (listOpts) => listThreads(ctx, argv, listOpts.cwd, listOpts.env),
    readNativeHistory: (historyOpts: NativeHistoryRequest) => readCodexHistory(ctx, argv, historyOpts),
    listMcpServers: (listOpts) =>
      listCodexMcpServers({
        binary: argv[0] ?? 'codex',
        ...(listOpts.cwd === undefined ? {} : { cwd: listOpts.cwd }),
        ...(listOpts.env === undefined ? {} : { env: listOpts.env }),
      }),
    ...createCodexIntegrationMethods(argv[0] ?? 'codex'),
    listCommands: (cmdOpts) =>
      listCodexCommands({
        ...(cmdOpts.cwd === undefined ? {} : { cwd: cmdOpts.cwd }),
        ...(cmdOpts.env === undefined ? {} : { env: cmdOpts.env }),
      }),
    models: (env) => listModels(ctx, argv, env),
    quota: (env) => readQuota(ctx, argv, env),
  });
}
