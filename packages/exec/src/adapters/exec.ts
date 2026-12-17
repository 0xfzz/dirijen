/**
 * `defineExecAdapter` — the common case: a CLI that prints one JSON object per
 * line and reads the prompt on stdin.
 *
 * This replaces the old TOML manifest tier. What used to be `[[stream.map]]` tables
 * is now a typed `rules` array of functions, so reading a field is
 * `(line) => line.usage.input_tokens` — type-checked, debuggable, and testable
 * without a parser or a path language.
 */

import { permissionModesFrom } from '@dirijen/adapter-utils';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AgentAdapter,
  type AgentEvent,
  CONTRACT_VERSION,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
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
  removeStagedFiles,
  stageJsonFile,
  validateSpec,
} from './common.ts';
import { openExecSession } from './exec-session.ts';

export interface BuilderDeps {
  ctx: AdapterCtx;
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
  const login = spec.login ? loginWith(deps.ctx, spec.login) : undefined;

  const adapter: AgentAdapter = {
    contract: CONTRACT_VERSION,
    id: spec.id,
    name: spec.name,
    ...(spec.description ? { description: spec.description } : {}),
    ...(spec.homepage !== undefined ? { homepage: spec.homepage } : {}),
    tier: spec.tier ?? 'T1',
    capabilities: capabilitiesFor(spec, { selectModel }),
    auth: spec.auth,
    attention: attentionFor(spec.attention),
    ...(spec.attention?.onNoAnswer !== undefined ? { onNoAnswer: spec.attention.onNoAnswer } : {}),
    // Declared by the spec, so every adapter exposes
    // its real modes with no per-adapter code.
    permissionModes: () => permissionModesFrom(spec.permissions?.modes),
    effortLevels: () => spec.effortLevels ?? [],
    probe: probeWith(deps.ctx, spec.probe, spec.auth),
    ...(models ? { models } : {}),
    ...(login !== undefined ? { login } : {}),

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
          ...(opts.resume !== undefined ? { resume: opts.resume } : {}),
          ...(spec.commands !== undefined ? { commands: spec.commands } : {}),
          ...(spec.mcp !== undefined ? { mcp: spec.mcp } : {}),
          ...(spec.usage !== undefined ? { usage: spec.usage } : {}),
          ...(spec.quota !== undefined ? { quota: spec.quota } : {}),
          ...(spec.control !== undefined ? { control: spec.control } : {}),
        });

        yield* runExec(deps.ctx, {
          argv: launch.argv,
          cwd: opts.cwd,
          ...(opts.env !== undefined ? { env: opts.env } : {}),
          ...(launch.stdin !== undefined ? { stdinPayload: launch.stdin } : {}),
          keepStdinOpen: launch.keepStdinOpen,
          ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
          mapLine,
          onStderr: (line) => deps.ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
        });
      } finally {
        await removeStagedFiles(deps.ctx, stagedPaths);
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
    ...(spec.inspectIntegrations ? { inspectIntegrations: spec.inspectIntegrations } : {}),
    ...(spec.installIntegration ? { installIntegration: spec.installIntegration } : {}),
  };

  return adapter;
}
