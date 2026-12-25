/**
 * `defineExecAdapter` — the common case: a CLI that prints one JSON object per
 * line and reads the prompt on stdin.
 *
 * This replaces the old TOML manifest tier. What used to be `[[stream.map]]` tables
 * is now a typed `rules` array of functions, so reading a field is
 * `(line) => line.usage.input_tokens` — type-checked, debuggable, and testable
 * without a parser or a path language.
 */

import { assembleAdapter } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type {
  AdapterCtx,
  AgentAdapter,
  AgentEvent,
  RunOptions,
  SessionLaunch,
} from '@dirijen/protocol/adapter';
import type { ExecAdapterSpec } from '../spec.ts';
import { runExec } from '../transport/exec.ts';
import {
  buildLaunch,
  capabilitiesFor,
  checkRules,
  compileRulesForSpec,
  mcpServerConfig,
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

  // A model is selectable iff the spec says HOW: a launch flag (or an explicit
  // capability for a spec that builds its own argv in `run`).
  const selectModel = spec.launch.model !== undefined || spec.capabilities?.selectModel === true;

  return assembleAdapter(spec, {
    ctx: deps.ctx,
    capabilities: capabilitiesFor(spec, { selectModel }),
    defaultTier: 'T1',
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
        const mapLine = compileRulesForSpec(spec, {
          attention: opts.attention,
          cwd: opts.cwd,
          ...(opts.resume !== undefined ? { resume: opts.resume } : {}),
        });

        yield* runExec(deps.ctx, {
          argv: launch.argv,
          cwd: opts.cwd,
          ...(opts.env !== undefined ? { env: opts.env } : {}),
          ...(launch.stdin !== undefined ? { stdinPayload: launch.stdin } : {}),
          keepStdinOpen: launch.keepStdinOpen,
          ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
          ...(spec.limits?.transport?.killGraceMs !== undefined
            ? { killGraceMs: spec.limits.transport.killGraceMs }
            : {}),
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
          openSession: async (launch: SessionLaunch) =>
            openExecSession(deps.ctx, spec, launch, {
              ...(spec.controlTimeoutMs !== undefined ? { controlTimeoutMs: spec.controlTimeoutMs } : {}),
              ...(spec.limits?.transport?.killGraceMs !== undefined
                ? { killGraceMs: spec.limits.transport.killGraceMs }
                : {}),
            }),
        }
      : {}),
  });
}
