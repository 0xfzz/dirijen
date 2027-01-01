/**
 * Web-host coordination bridge: opens the coordination service with the shared
 * hook pipeline, registers coordinated sessions in web client state (including
 * legacy participants on boot and newly spawned ones from the journal), and
 * forwards coordination journal events to the plugin event bus.
 */
import { type CoordService, createCoordService } from '@dirijen/coordination';
import type { ApprovalPins, SqlDatabase } from '@dirijen/platform';
import type { Dirijen } from '@dirijen/protocol';
import type { ServerHookPipeline } from '@dirijen/web-sdk/server';
import type { ClientState } from './client-state.ts';
import { createCoordHooks } from './server-coordination-hooks.ts';

export interface CoordinationBridgeOptions {
  readonly db: SqlDatabase;
  readonly dirijen: Dirijen;
  readonly stateDir: string;
  readonly hooks: ServerHookPipeline;
  readonly clientState: ClientState;
  /** Operator approvals for repository worktree config. */
  readonly approvals: ApprovalPins;
  /** `false` when the operator started the host with `--skip-integration-hooks`. */
  readonly integrationHooks: boolean;
  /** Publish a coordination-namespaced plugin event (`pluginId` is `coordination`). */
  readonly publish: (type: string, data: unknown) => void;
  /** When true, skip boot reconciliation/journal subscription until `finalize()` runs after host lock election. */
  readonly deferReconcile?: boolean;
}

export interface CoordinationBridge {
  readonly service: CoordService;
  readonly unsubscribe: () => void;
  /** Run boot reconciliation, register legacy participants, and subscribe journal. Idempotent. */
  readonly finalize: () => Promise<void>;
}

async function ensureCoordinatedSessionVisible(
  dirijen: Dirijen,
  clientState: ClientState,
  sessionId: string,
  label?: string,
): Promise<void> {
  try {
    const session = await dirijen.sessions.get(sessionId);
    try {
      clientState.decorateSession(session);
      return;
    } catch {
      // Not registered in a web workspace yet.
    }
    let targetWorkspaceId: string | undefined;
    if (session.parentSessionId !== undefined && session.parentSessionId !== null) {
      try {
        const parent = await dirijen.sessions.get(session.parentSessionId);
        targetWorkspaceId = clientState.decorateSession(parent).workspaceId;
      } catch {
        // Fall back to default workspace below.
      }
    }
    if (targetWorkspaceId === undefined) {
      targetWorkspaceId = clientState.listWorkspaces()[0]?.id;
    }
    if (targetWorkspaceId === undefined) return;
    await clientState.onSessionCreated(session, targetWorkspaceId);
    if ((session.title === undefined || session.title.trim() === '') && label && label.trim() !== '') {
      await clientState.rename(session, label.trim());
    }
  } catch {
    // Best-effort registration; session may have been deleted.
  }
}

export async function attachCoordinationBridge(
  options: CoordinationBridgeOptions,
): Promise<CoordinationBridge> {
  const { db, dirijen, stateDir, hooks, clientState, publish } = options;
  const service = createCoordService({
    db,
    dirijen,
    stateDir,
    hooks: createCoordHooks(hooks),
    approvals: options.approvals,
    workspaceConfig: { integrationHooks: options.integrationHooks },
    isSessionArchived: async (sessionId) => {
      try {
        return clientState.decorateSession(await dirijen.sessions.get(sessionId)).archived === true;
      } catch {
        // Not registered in a web workspace, so it was never archived here.
        return false;
      }
    },
  });
  const delegationUnsub = service.delegations.subscribe((delegation) => {
    publish('delegation.updated', {
      id: delegation.id,
      sourceSessionId: delegation.sourceSessionId,
      targetSessionId: delegation.targetSessionId,
      state: delegation.state,
    });
  });

  try {
    clientState.setCoordinationService(service);
    let journalUnsub: (() => void) | null = null;
    let finalized = false;

    const finalize = async (): Promise<void> => {
      if (finalized) return;
      finalized = true;
      await service.reconcileOnBoot();

      const ensureVisible = (sessionId: string, label?: string): Promise<void> =>
        ensureCoordinatedSessionVisible(dirijen, clientState, sessionId, label);

      for (const p of service.store.listParticipants()) {
        if (p.sessionId !== null) {
          await ensureVisible(p.sessionId, p.name ?? p.role);
        }
      }

      journalUnsub = service.journal.subscribe((event) => {
        if (event.type === 'participant.spawned' && typeof event.data['sessionId'] === 'string') {
          const spawnedSessionId = event.data['sessionId'];
          const label =
            typeof event.data['name'] === 'string'
              ? event.data['name']
              : typeof event.data['role'] === 'string'
                ? event.data['role']
                : undefined;
          void ensureVisible(spawnedSessionId, label).then(() => {
            publish('participant.registered', { sessionId: spawnedSessionId });
          });
        }
        publish(event.type, {
          seq: event.seq,
          type: event.type,
          rootId: event.rootId,
          subjectId: event.subjectId,
          data: event.data,
          ts: event.ts,
        });
      });
    };

    if (options.deferReconcile !== true) {
      await finalize();
    }

    return {
      service,
      unsubscribe: () => {
        journalUnsub?.();
        journalUnsub = null;
        delegationUnsub();
      },
      finalize,
    };
  } catch (error) {
    await service.close().catch(() => {});
    throw error;
  }
}
