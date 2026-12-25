/**
 * OS-bound coordinator daemon host builder used by `agent daemon`.
 *
 * Wired into `CliContext.startCoordDaemon` at the `src/cli.ts` composition
 * root so the command itself stays port-only and testable with fakes.
 */
import {
  type CoordHost,
  type CoordService,
  coordDbPath,
  createCoordService,
  startCoordHost,
} from '@dirijen/coordination';
import { createDirijen } from '@dirijen/runtime';
import { dedupeAdapters } from '../adapter-loader.ts';
import { secondsToMilliseconds } from '../config.ts';
import type { CoordDaemonHandle, CoordDaemonStartRequest } from '../ports.ts';

export async function startCoordDaemon(request: CoordDaemonStartRequest): Promise<CoordDaemonHandle> {
  const adapters = dedupeAdapters(request.adapters);
  let serviceRef: CoordService | null = null;
  const dirijen = await createDirijen({
    stateDir: request.stateDir,
    interactive: true,
    ...(adapters.length > 0 ? { adapters: [...adapters] } : {}),
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  let service: CoordService | null = null;
  let host: CoordHost | null = null;
  const closeResources = async (): Promise<void> => {
    if (host !== null) await host.close();
    if (service !== null) await service.close();
    await dirijen.close();
  };
  try {
    service = createCoordService({
      path: coordDbPath(request.stateDir),
      dirijen,
      stateDir: request.stateDir,
    });
    serviceRef = service;
    await service.reconcileOnBoot();
    host = await startCoordHost({
      service,
      stateDir: request.stateDir,
      mode: 'daemon',
      cwd: request.cwd,
      ...(request.idleTtlSeconds > 0
        ? { idleTtlMs: secondsToMilliseconds(request.idleTtlSeconds), onIdle: request.onIdle }
        : {}),
    });
    const closedHost = host;
    return {
      descriptor: closedHost.descriptor,
      close: closeResources,
    };
  } catch (error) {
    await closeResources().catch(() => undefined);
    throw error;
  }
}
