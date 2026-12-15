/**
 * `defineExecAdapter` — the common case: a CLI that prints one JSON object per
 * line and reads the prompt on stdin.
 *
 * This replaces the old TOML manifest tier. What used to be `[[stream.map]]` tables
 * is now a typed `rules` array of functions, so reading a field is
 * `(line) => line.usage.input_tokens` — type-checked, debuggable, and testable
 * without a parser or a path language.
 */
import {
  type AgentAdapter,
  type AgentEvent,
  CONTRACT_VERSION,
  type CoreCtx,
  createCtx,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/core/adapter';
import { permissionModesFrom } from '../data/permissions.ts';
import type { ExecAdapterSpec } from '../spec.ts';
import { runExec } from '../transport/exec.ts';
import {
  attentionFor,
  buildLaunch,
  capabilitiesFor,
  checkRules,
  compileRules,
  loginWith,
  mcpServerConfig,
  modelsWith,
  probeWith,
  stageJsonFile,
  validateSpec,
} from './common.ts';
import { openExecSession } from './exec-session.ts';

export interface BuilderDeps {
  ctx: CoreCtx;
}

export function defineExecAdapter(
  spec: ExecAdapterSpec,
  deps: BuilderDeps = { ctx: createCtx() },
): AgentAdapter {
  validateSpec(spec);
  checkRules(spec.rules, `adapters.${spec.id}`);

  const format = spec.streamFormat ?? 'ndjson';
  const structured = spec.attention?.structured === true;
  // A model is selectable iff the spec says HOW: a launch flag (or an explicit
  // capability for a spec that builds its own argv in `run`).
  const selectModel = spec.launch.model !== undefined || spec.capabilities?.selectModel === true;
  const models = modelsWith(deps.ctx, spec.probe, spec.models);

  const adapter: AgentAdapter = {
    contract: CONTRACT_VERSION,
    id: spec.id,
    name: spec.name,
    ...(spec.description ? { description: spec.description } : {}),
    homepage: spec.homepage,
    tier: spec.tier ?? 'T1',
    capabilities: capabilitiesFor(spec, { selectModel }),
    auth: spec.auth,
    attention: attentionFor(spec.attention),
    onNoAnswer: spec.attention?.onNoAnswer,
    // Declared by the spec, so every adapter exposes
    // its real modes with no per-adapter code.
    permissionModes: () => permissionModesFrom(spec.permissions?.modes),
    effortLevels: () => spec.effortLevels ?? [],
    probe: probeWith(deps.ctx, spec.probe, spec.auth),
    ...(models ? { models } : {}),
    ...(spec.login ? { login: loginWith(deps.ctx, spec.login) } : {}),

    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      // A payload flag that takes a FILE is staged before the argv is built and
      // removed afterwards however the turn ends. Doing it here keeps
      // `buildLaunch` synchronous and pure.
      const stagedPaths: string[] = [];
      try {
        const staged: { mcpConfig?: string; outputSchema?: string } = {};
        if (spec.launch.mcpConfig?.file === 'json' && opts.mcpServers?.length) {
          staged.mcpConfig = await stageJsonFile(
            deps.ctx,
            { mcpServers: mcpServerConfig(opts.mcpServers) },
            'mcp',
          );
          stagedPaths.push(staged.mcpConfig);
        }
        if (spec.launch.outputSchema?.file === 'json' && opts.outputSchema !== undefined) {
          staged.outputSchema = await stageJsonFile(deps.ctx, opts.outputSchema, 'schema');
          stagedPaths.push(staged.outputSchema);
        }

        const launch = buildLaunch(spec, opts, staged);
        const mapLine = compileRules(spec.rules, {
          format,
          structured,
          attention: opts.attention,
          cwd: opts.cwd,
          resume: opts.resume,
          commands: spec.commands,
          mcp: spec.mcp,
          usage: spec.usage,
          quota: spec.quota,
          control: spec.control,
        });

        yield* runExec(deps.ctx, {
          argv: launch.argv,
          cwd: opts.cwd,
          env: opts.env,
          stdinPayload: launch.stdin,
          keepStdinOpen: launch.keepStdinOpen,
          signal: opts.signal,
          mapLine,
          onStderr: (line) => deps.ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
        });
      } finally {
        await Promise.all(stagedPaths.map((path) => deps.ctx.fs.remove(path).catch(() => undefined)));
      }
    },

    // A spec that declares a session gets one; the same process then serves every turn.
    ...(spec.session
      ? {
          openSession: async (launch: SessionLaunch) => openExecSession(deps.ctx, spec, launch),
        }
      : {}),
    ...(spec.nativeHistory ? { readNativeHistory: spec.nativeHistory } : {}),
    ...(spec.nativeSessions ? { listNativeSessions: spec.nativeSessions } : {}),
    ...(spec.mcpServers ? { listMcpServers: spec.mcpServers } : {}),
    ...(spec.listCommands ? { listCommands: spec.listCommands } : {}),
  };

  return adapter;
}
