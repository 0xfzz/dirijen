/**
 * OS-bound coordinator daemon host builder used by `agent daemon`.
 *
 * Wired into `CliContext.startCoordDaemon` at the `src/cli.ts` composition
 * root so the command itself stays port-only and testable with fakes.
 */
import {
  approveWorktreeConfig,
  type CoordHost,
  type CoordService,
  coordDbPath,
  createCoordService,
  createSessionSurface,
  formatHostBudget,
  type McpBridge,
  type SessionSurface,
  startCoordHost,
  startMcpBridge,
} from '@dirijen/coordination';
import { CODE_TRUST_FILE, createApprovalPins } from '@dirijen/platform';
import { STATE_DIR_NAME } from '@dirijen/platform/config';
import { createDirijen, type RuntimeDaemonHandle, startRuntimeDaemon } from '@dirijen/runtime';
import { dedupeAdapters } from '../adapter-loader.ts';
import { secondsToMilliseconds } from '../config.ts';
import type { CoordDaemonHandle, CoordDaemonStartRequest } from '../ports.ts';

export async function startCoordDaemon(request: CoordDaemonStartRequest): Promise<CoordDaemonHandle> {
  const adapters = dedupeAdapters(request.adapters);
  let serviceRef: CoordService | null = null;
  let sessionSurface: SessionSurface | null = null;
  const dirijen = await createDirijen({
    stateDir: request.stateDir,
    interactive: true,
    ...(adapters.length > 0 ? { adapters: [...adapters] } : {}),
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
    sessionMcpServers: (session, adapter) => sessionSurface?.mcpServers(session, adapter),
    sessionSkillPreload: (session) => sessionSurface?.skillPreload(session),
    onSessionClosed: (sessionId) => mcpBridge?.revokeSession(sessionId),
  });
  let service: CoordService | null = null;
  let host: CoordHost | null = null;
  let runtimeDaemon: RuntimeDaemonHandle | null = null;
  let mcpBridge: McpBridge | null = null;
  const closeResources = async (): Promise<void> => {
    if (runtimeDaemon !== null) await runtimeDaemon.close();
    if (mcpBridge !== null) await mcpBridge.close();
    if (host !== null) await host.close();
    if (service !== null) await service.close();
    await dirijen.close();
  };
  try {
    const approvals = createApprovalPins({
      storePath: `${request.homeDir}/${STATE_DIR_NAME}/${CODE_TRUST_FILE}`,
    });
    const notice =
      request.trustLocalCode === true ? await approveWorktreeConfig(request.cwd, approvals) : null;
    service = createCoordService({
      path: coordDbPath(request.stateDir),
      dirijen,
      stateDir: request.stateDir,
      approvals,
      workspaceConfig: { integrationHooks: request.skipIntegrationHooks !== true },
    });
    serviceRef = service;
    const activeService = service;
    mcpBridge = await startMcpBridge({
      service: activeService,
      resolveSessionCwd: async (sessionId) => {
        try {
          return (await dirijen.sessions.get(sessionId)).cwd;
        } catch {
          return undefined;
        }
      },
    });
    const adapterMcp = new Map(adapters.map((adapter) => [adapter.id, adapter.capabilities.mcp === true]));
    sessionSurface = createSessionSurface({
      bridge: mcpBridge,
      stateDir: request.stateDir,
      service: activeService,
      mcpAvailable: (session) => adapterMcp.get(session.adapterId) ?? false,
    });
    host = await startCoordHost({
      service,
      stateDir: request.stateDir,
      mode: 'daemon',
      cwd: request.cwd,
      ...(request.idleTtlSeconds > 0
        ? { idleTtlMs: secondsToMilliseconds(request.idleTtlSeconds), onIdle: request.onIdle }
        : {}),
    });
    // Only the host that won the lock may change limits.
    if (request.runBudget !== undefined) service.budgets.setHostDefault(request.runBudget);
    // Reconcile only after winning coord-host.lock so a conflicting daemon
    // never marks a live host's active participants failed.
    await service.reconcileOnBoot();
    runtimeDaemon = await startRuntimeDaemon({
      dirijen,
      stateDir: request.stateDir,
      cwd: request.cwd,
      ...(request.onIdle !== undefined ? { onStopRequested: request.onIdle } : {}),
    });
    const closedHost = host;
    const notices = [notice, formatHostBudget(service.budgets.hostDefault())].filter((line) => line !== null);
    return {
      descriptor: closedHost.descriptor,
      ...(notices.length > 0 ? { notice: notices.join('\n') } : {}),
      close: closeResources,
    };
  } catch (error) {
    await closeResources().catch(() => undefined);
    throw error;
  }
}
