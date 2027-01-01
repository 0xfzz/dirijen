/**
 * Pi RPC adapter — one long-lived `pi --mode rpc` subprocess per session.
 */
import { join } from 'node:path';
import {
  discoverCommandsFromSources,
  loginWith,
  permissionModesFrom,
  reconcileToolHistoryBlock,
  resolveHomeDir,
} from '@dirijen/harness-kit';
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
import { PI_DESCRIPTOR } from './descriptor.ts';
import { piTools } from './pi-events.ts';
import { readPiHistory } from './pi-history.ts';
import { createPiIntegrationMethods, listPiMcpServers } from './pi-mcp.ts';
import { listPiModels } from './pi-models.ts';
import { withPiNormalization } from './pi-normalize.ts';
import { probePi } from './pi-probe.ts';
import { openPiSession } from './pi-session.ts';
import { listPiSessions, piAgentDir } from './pi-sessions.ts';

export const PI_RPC_ARGV = [PI_DESCRIPTOR.binary, ...PI_DESCRIPTOR.rpcArgs];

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
    allowed: [...PI_DESCRIPTOR.auth.allowed],
    orchestratorConsumerOAuth: PI_DESCRIPTOR.auth.orchestratorConsumerOAuth,
    requiresUnmodifiedBinary: PI_DESCRIPTOR.auth.requiresUnmodifiedBinary,
  };

  const login = loginProvider
    ? loginWith(ctx, { argv: [baseArgv[0] ?? PI_DESCRIPTOR.binary, 'auth', 'login', loginProvider] })
    : undefined;
  const adapter = defineAdapter({
    id: PI_DESCRIPTOR.id,
    name: PI_DESCRIPTOR.displayName,
    description: PI_DESCRIPTOR.description,
    homepage: PI_DESCRIPTOR.homepage,
    tier: PI_DESCRIPTOR.tier,
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      mcp: true,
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
    usageProfile: {
      verified: true,
      missesTokens: false,
      reportsCost: true,
      costReport: 'per-turn',
      cacheInInput: false,
      reasoningSeparate: false,
    },
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      persistence: 'none',
    },

    permissionModes: () => permissionModesFrom({ ...PI_DESCRIPTOR.permissionModes }),
    probe: (env) => probePi(ctx, baseArgv[0] ?? PI_DESCRIPTOR.binary, env),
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
    listNativeSessions: (listOpts) => listPiSessions({ ...listOpts, ctx }),
    readNativeHistory: (historyOpts) => readPiHistory({ ...historyOpts, ctx }),
    normalizeToolBlock: (block) => reconcileToolHistoryBlock(block, piTools),
    listMcpServers: (listOpts) =>
      listPiMcpServers({
        ...(listOpts.cwd === undefined ? {} : { cwd: listOpts.cwd }),
        ...(listOpts.env === undefined ? {} : { env: listOpts.env }),
        ctx,
      }),
    ...createPiIntegrationMethods(ctx),
    listCommands: (cmdOpts) => {
      const agentDir = piAgentDir(cmdOpts.env, ctx.homeDir(), ctx);
      const home = resolveHomeDir(cmdOpts.env, ctx.homeDir());
      const sources = [
        ...(cmdOpts.cwd
          ? [
              {
                dir: join(cmdOpts.cwd, PI_DESCRIPTOR.paths.projectDir, PI_DESCRIPTOR.paths.skillsDirName),
                kind: 'skills' as const,
                prefix: 'skill:',
              },
              {
                dir: join(cmdOpts.cwd, PI_DESCRIPTOR.paths.agentsDir, PI_DESCRIPTOR.paths.skillsDirName),
                kind: 'skills' as const,
                prefix: 'skill:',
              },
              {
                dir: join(cmdOpts.cwd, PI_DESCRIPTOR.paths.projectDir, PI_DESCRIPTOR.paths.promptsDirName),
                kind: 'markdown' as const,
              },
            ]
          : []),
        { dir: join(agentDir, PI_DESCRIPTOR.paths.skillsDirName), kind: 'skills' as const, prefix: 'skill:' },
        {
          dir: join(home, PI_DESCRIPTOR.paths.agentsDir, PI_DESCRIPTOR.paths.skillsDirName),
          kind: 'skills' as const,
          prefix: 'skill:',
        },
        { dir: join(agentDir, PI_DESCRIPTOR.paths.promptsDirName), kind: 'markdown' as const },
      ];
      const builtIn: Command[] = [
        {
          name: 'compact',
          description: 'Compact conversation context to reduce token usage',
          input: { hint: 'optional custom instructions' },
        },
      ];
      return discoverCommandsFromSources(sources, builtIn, {
        fs: {
          readDir: (dir) => ctx.fs.readdir(dir, { withFileTypes: true }),
          readFile: (file) => ctx.fs.readFile(file, 'utf8'),
        },
      });
    },
    models: (env) => listPiModels(ctx, baseArgv, env),
  });
  return withPiNormalization(adapter);
}
