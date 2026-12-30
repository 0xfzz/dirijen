/**
 * `dirijen agent daemon` command.
 */
import {
  AGENT_ENV_KEYS,
  CoordHostConflictError,
  type CoordHostDescriptor,
  DEFAULT_PING_TIMEOUT_MS,
  parseBudgetFlags,
} from '@dirijen/coordination';
import { resolveCliConfig } from '../../config.ts';
import { printJson } from '../../parsing.ts';
import type { CoordDaemonHandle } from '../../ports.ts';
import { createAdapterLoader, dedupeAdapters } from '../../wrappers.ts';
import type { AgentCommand } from '../helpers.ts';

export const daemon: AgentCommand = async (ctx) => {
  const config = resolveCliConfig({
    args: ctx.args,
    env: ctx.env,
    cwd: ctx.cwd,
    homeDir: ctx.homeDir,
  });
  const stateDir = config.stateDir;
  if (ctx.args.has('status')) {
    const descriptor = ctx.coordHost.readDescriptor(stateDir);
    if (descriptor === null) {
      if (ctx.args.has('json')) return printJson(ctx, null);
      return ctx.out('no coordination host');
    }
    if (ctx.args.has('json')) return printJson(ctx, descriptor);
    return ctx.out(
      `${descriptor.pid} ${descriptor.mode} ${descriptor.transport} ${descriptor.endpoint} started=${new Date(descriptor.startedAt).toISOString()}`,
    );
  }
  if (ctx.args.has('stop')) {
    const descriptor: CoordHostDescriptor | null = ctx.coordHost.readDescriptor(stateDir);
    if (descriptor === null || !ctx.coordHost.isPidAlive(descriptor.pid, descriptor.startId)) {
      if (ctx.args.has('json')) return printJson(ctx, { stopped: false });
      return ctx.out('no coordination host');
    }
    // A bare PID may since belong to an unrelated process. Signal it only when the
    // recorded identity matched above, or the host itself answers.
    const verified =
      descriptor.startId !== undefined || (await ctx.coordHost.ping(stateDir, DEFAULT_PING_TIMEOUT_MS));
    if (!verified) {
      if (ctx.args.has('json')) return printJson(ctx, { stopped: false });
      return ctx.out(`not stopping pid ${descriptor.pid}: it does not answer as a coordination host`);
    }
    ctx.killProcess(descriptor.pid, 'SIGTERM');
    if (ctx.args.has('json')) return printJson(ctx, { stopped: true, pid: descriptor.pid });
    return ctx.out(`stopped ${descriptor.pid}`);
  }

  const runBudget = parseBudgetFlags((flag) => ctx.args.flag(flag));
  if (runBudget !== undefined && ctx.env[AGENT_ENV_KEYS.id] !== undefined) {
    throw new Error('run budgets are set by a person, not from an agent session');
  }
  const idleTtlSeconds = config.daemon.idleTtlSeconds;
  const explicitSpecifiers = config.adapters;
  let adapters = dedupeAdapters(ctx.wrappers?.adapters ?? []);
  if (ctx.wrappers === undefined) {
    const loader = createAdapterLoader({
      cwd: ctx.cwd,
      home: ctx.homeDir,
      ...(ctx.entryPath !== undefined ? { cliEntryPath: ctx.entryPath } : {}),
      onFailure: (failure) => {
        ctx.stderr(`dirijen: could not load adapter ${failure.source}: ${failure.message}\n`);
      },
    });
    // Reuse the injected wrapper-loading port when present, then let one
    // loader discover remaining dirs and dedupe everything by id.
    const portWrappers = ctx.loadWrappers !== undefined ? await ctx.loadWrappers() : undefined;
    if (portWrappers !== undefined) {
      await loader.markLoadedSpecifiers(explicitSpecifiers);
      const discovered = await loader.discover();
      adapters = dedupeAdapters([...(portWrappers.adapters ?? []), ...discovered]);
    } else {
      const loaded =
        explicitSpecifiers.length > 0
          ? await loader.load({ explicitSpecifiers, discover: true })
          : await loader.load({ discover: true });
      adapters = dedupeAdapters(loaded.adapters);
    }
  }

  let shutdownResolve: (() => void) | null = null;
  const shutdown = new Promise<void>((done) => {
    shutdownResolve = done;
  });
  const triggerShutdown = (): void => {
    shutdownResolve?.();
  };
  let host: CoordDaemonHandle | null = null;
  try {
    host = await ctx.startCoordDaemon({
      stateDir,
      idleTtlSeconds,
      adapters,
      cwd: ctx.cwd,
      homeDir: ctx.homeDir,
      ...(ctx.args.has('skip-integration-hooks') ? { skipIntegrationHooks: true } : {}),
      ...(ctx.args.has('trust-local-code') ? { trustLocalCode: true } : {}),
      ...(runBudget !== undefined ? { runBudget } : {}),
      onIdle: triggerShutdown,
    });
    if (host.notice !== undefined) ctx.stderr(`dirijen: ${host.notice}\n`);
    if (ctx.args.has('json')) {
      printJson(ctx, host.descriptor);
    } else {
      ctx.out(`listening ${host.descriptor.endpoint} pid=${host.descriptor.pid}`);
    }
    await Promise.race([shutdown, ctx.waitForShutdownSignal()]);
  } catch (error) {
    if (error instanceof CoordHostConflictError && error.action === 'reuse_existing_host') {
      if (runBudget !== undefined) {
        throw new Error(
          'run budget not applied: a coordination host is already running. Stop it first, or restart the web server with the flag.',
        );
      }
      const existing = error.owner ?? ctx.coordHost.readDescriptor(stateDir);
      if (ctx.args.has('json')) {
        printJson(ctx, existing);
      } else if (existing === null) {
        ctx.out('coordination host already running');
      } else {
        ctx.out(`already running ${existing.mode} ${existing.endpoint} pid=${existing.pid}`);
      }
      return;
    }
    throw error;
  } finally {
    if (host !== null) await host.close();
  }
};
