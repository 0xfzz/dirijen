/**
 * Pi RPC adapter — one long-lived `pi --mode rpc` subprocess per session.
 */
import {
  type AgentAdapter,
  type AgentEvent,
  type AuthProfile,
  type CoreCtx,
  createCtx,
  defineAdapter,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/core/adapter';
import { readPiHistory } from './pi-history.ts';
import { listPiMcpServers } from './pi-mcp.ts';
import { listPiModels } from './pi-models.ts';
import { probePi } from './pi-probe.ts';
import { openPiSession } from './pi-session.ts';
import { listPiSessions } from './pi-sessions.ts';

export const PI_RPC_ARGV = ['pi', '--mode', 'rpc'];

export interface PiAdapterOptions {
  /** Override the argv used to launch Pi in RPC mode (useful for test doubles). */
  argv?: string[];
  /** Override the `CoreCtx` used for spawning and filesystem probes. */
  ctx?: CoreCtx;
}

export function createPiAdapter(opts: PiAdapterOptions = {}): AgentAdapter {
  const baseArgv = opts.argv ?? PI_RPC_ARGV;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const auth: AuthProfile = {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: false,
  };

  return defineAdapter({
    id: 'pi',
    name: 'Pi',
    homepage: 'https://github.com/earendil-works/pi',
    tier: 'T2',
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      mcp: false,
      images: true,
      selectModel: true,
      commands: true,
      modes: false,
      cancel: true,
      structuredOutput: false,
      effort: true,
      compact: true,
      config: true,
      shell: true,
    },
    auth,
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      persistence: 'none',
    },

    probe: (env) => probePi(ctx, baseArgv[0] ?? 'pi', env),

    async *run(runOptions: RunOptions): AsyncIterable<AgentEvent> {
      const session = await openPiSession(ctx, baseArgv, runOptions);
      const onAbort = (): void => {
        void session.interrupt?.();
      };
      runOptions.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        yield* session.send(runOptions);
      } finally {
        runOptions.signal?.removeEventListener('abort', onAbort);
        await session.close();
      }
    },

    openSession: (launch: SessionLaunch) => openPiSession(ctx, baseArgv, launch),
    listNativeSessions: (listOpts) => listPiSessions(listOpts),
    readNativeHistory: (historyOpts) => readPiHistory(historyOpts),
    listMcpServers: (listOpts) => listPiMcpServers({ cwd: listOpts.cwd, env: listOpts.env }),
    models: (env) => listPiModels(ctx, baseArgv, env),
  });
}
