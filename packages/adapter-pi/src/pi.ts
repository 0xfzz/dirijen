/**
 * Pi RPC adapter — one long-lived `pi --mode rpc` subprocess per session.
 */
import { join } from 'node:path';
import {
  discoverCommandsFromSources,
  loginWith,
  permissionModesFrom,
  resolveHomeDir,
} from '@dirijen/adapter-utils';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AgentAdapter,
  type AgentEvent,
  type AuthProfile,
  type Command,
  defineAdapter,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import { readPiHistory } from './pi-history.ts';
import { createPiIntegrationMethods, listPiMcpServers } from './pi-mcp.ts';
import { listPiModels } from './pi-models.ts';
import { probePi } from './pi-probe.ts';
import { openPiSession } from './pi-session.ts';
import { listPiSessions, piAgentDir } from './pi-sessions.ts';

export const PI_RPC_ARGV = ['pi', '--mode', 'rpc'];

export interface PiAdapterOptions {
  /** Override the argv used to launch Pi in RPC mode (useful for test doubles). */
  argv?: string[];
  /** Override the `AdapterCtx` used for spawning and filesystem probes. */
  ctx?: AdapterCtx;
  /** Optional provider id for `pi auth login <provider>`. */
  loginProvider?: string;
}

export function createPiAdapter(opts: PiAdapterOptions = {}): AgentAdapter {
  const baseArgv = opts.argv ?? PI_RPC_ARGV;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const loginProvider = opts.loginProvider?.trim() || undefined;
  const auth: AuthProfile = {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: false,
  };

  const login = loginProvider
    ? loginWith(ctx, { argv: [baseArgv[0] ?? 'pi', 'auth', 'login', loginProvider] })
    : undefined;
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
      modes: true,
      cancel: true,
      structuredOutput: false,
      effort: true,
      compact: true,
      config: true,
      shell: true,
      ...(loginProvider ? { login: true } : {}),
    },
    auth,
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      persistence: 'none',
    },

    permissionModes: () => permissionModesFrom({ ask: 'ask', bypass: 'bypass' }),
    probe: (env) => probePi(ctx, baseArgv[0] ?? 'pi', env),
    ...(login === undefined ? {} : { login }),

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
    listMcpServers: (listOpts) =>
      listPiMcpServers({
        ...(listOpts.cwd === undefined ? {} : { cwd: listOpts.cwd }),
        ...(listOpts.env === undefined ? {} : { env: listOpts.env }),
      }),
    ...createPiIntegrationMethods(),
    listCommands: (cmdOpts) => {
      const agentDir = piAgentDir(cmdOpts.env);
      const home = resolveHomeDir(cmdOpts.env);
      const sources = [
        ...(cmdOpts.cwd
          ? [
              { dir: join(cmdOpts.cwd, '.pi', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
              { dir: join(cmdOpts.cwd, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
              { dir: join(cmdOpts.cwd, '.pi', 'prompts'), kind: 'markdown' as const },
            ]
          : []),
        { dir: join(agentDir, 'skills'), kind: 'skills' as const, prefix: 'skill:' },
        { dir: join(home, '.agents', 'skills'), kind: 'skills' as const, prefix: 'skill:' },
        { dir: join(agentDir, 'prompts'), kind: 'markdown' as const },
      ];
      const builtIn: Command[] = [
        {
          name: 'compact',
          description: 'Compact conversation context to reduce token usage',
          input: { hint: 'optional custom instructions' },
        },
      ];
      return discoverCommandsFromSources(sources, builtIn);
    },
    models: (env) => listPiModels(ctx, baseArgv, env),
  });
}
