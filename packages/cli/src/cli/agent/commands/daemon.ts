/**
 * `dirijen agent daemon` command.
 */
import {
  type CoordHostDescriptor,
  type CoordService,
  coordDbPath,
  createCoordService,
  isPidAlive,
  readCoordHostDescriptor,
  startCoordHost,
} from '@dirijen/coordination';
import { createDirijen } from '@dirijen/runtime';
import { loadReadOnlyAdapters, wrapperSpecifiers } from '../../wrappers.ts';
import type { AgentCommand } from '../helpers.ts';
import { parseNonNegativeInt, printJson, stateDirFor } from '../helpers.ts';

export const daemon: AgentCommand = async (ctx) => {
  const stateDir = stateDirFor(ctx);
  if (ctx.args.has('status')) {
    const descriptor = readCoordHostDescriptor(stateDir);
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
    const descriptor: CoordHostDescriptor | null = readCoordHostDescriptor(stateDir);
    if (descriptor === null || !isPidAlive(descriptor.pid)) {
      if (ctx.args.has('json')) return printJson(ctx, { stopped: false });
      return ctx.out('no coordination host');
    }
    process.kill(descriptor.pid, 'SIGTERM');
    if (ctx.args.has('json')) return printJson(ctx, { stopped: true, pid: descriptor.pid });
    return ctx.out(`stopped ${descriptor.pid}`);
  }

  const idleTtlSeconds = parseNonNegativeInt(ctx.args.flag('idle-ttl'), 'idle-ttl') ?? 300;
  const loadedWrappers = (await ctx.loadWrappers?.()) ?? ctx.wrappers;
  const discoveredAdapters =
    ctx.wrappers !== undefined
      ? []
      : await loadReadOnlyAdapters({
          explicitSpecifiers: wrapperSpecifiers(ctx.args.all('adapter'), process.env['DIRIJEN_ADAPTERS']),
          cwd: process.cwd(),
        });
  const adapterMap = new Map((loadedWrappers?.adapters ?? []).map((a) => [a.id, a]));
  for (const a of discoveredAdapters) {
    if (!adapterMap.has(a.id)) adapterMap.set(a.id, a);
  }
  const adapters = [...adapterMap.values()];

  let serviceRef: CoordService | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    ...(adapters.length > 0 ? { adapters } : {}),
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  serviceRef = service;
  await service.reconcileOnBoot();

  let host: Awaited<ReturnType<typeof startCoordHost>> | null = null;
  let shutdownResolve: (() => void) | null = null;
  const triggerShutdown = (): void => {
    shutdownResolve?.();
  };

  try {
    host = await startCoordHost({
      service,
      stateDir,
      mode: 'daemon',
      cwd: process.cwd(),
      ...(idleTtlSeconds > 0 ? { idleTtlMs: idleTtlSeconds * 1000, onIdle: triggerShutdown } : {}),
    });
    if (ctx.args.has('json')) {
      printJson(ctx, host.descriptor);
    } else {
      ctx.out(`listening ${host.descriptor.endpoint} pid=${host.descriptor.pid}`);
    }
    await new Promise<void>((done) => {
      shutdownResolve = done;
      process.once('SIGTERM', done);
      process.once('SIGINT', done);
    });
  } finally {
    if (host !== null) await host.close();
    await service.close();
    await dirijen.close();
  }
};
