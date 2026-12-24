/**
 * Boot-time session recovery extracted from `sessions.ts`.
 */
import type { AgentEvent, Session } from '@dirijen/protocol';
import type { SessionsOptions } from './config.ts';
import type { Sessions } from './contracts.ts';

export interface RecoveryMethodDeps {
  readonly store: SessionsOptions['store'];
  readonly now: () => number;
  readonly expirePending: ReturnType<
    typeof import('./facade-helpers.ts').createFacadeHelpers
  >['expirePending'];
  readonly turns: ReturnType<typeof import('./turn.ts').createTurnRunner>;
  readonly projectedMessages: ReturnType<
    typeof import('./projection-cache.ts').createProjectionCache
  >['projectedMessages'];
  readonly bus: SessionsOptions['bus'];
}

export function createRecoveryMethods(deps: RecoveryMethodDeps): Pick<Sessions, 'recover'> {
  const { store, now, expirePending, turns, projectedMessages, bus } = deps;
  return {
    async recover() {
      const midTurn: Array<Session['state']> = ['working', 'blocked', 'starting'];
      for (const session of store.allSessions()) {
        const isRunning = turns.isRunning(session.id);
        if (isRunning) {
          // A live turn owns its session: recovery must not expire attention,
          // rewrite state/transcript, or persist a snapshot under it.
          continue;
        }
        expirePending(session, 'runtime restarted');
        if (midTurn.includes(session.state)) {
          session.state = 'unknown';
          session.updatedAt = now();
        }
        // Lifetimes the previous process left at `running` in the transcript:
        // their finish died with it (hard kill, crash) and no new process will
        // ever deliver it — the queue that carried it is gone. Close them as
        // cancelled in the log (idempotent: a second boot finds none open),
        // with one notice saying so, instead of stranding a spinner that
        // repaints on every load.
        const openTools = new Set<string>();
        const openTasks = new Set<string>();
        const openSubagents = new Set<string>();
        for (const message of projectedMessages(session.id, {})) {
          for (const block of message.blocks) {
            if (
              block.type === 'tool_call' &&
              (block.status === 'in_progress' || block.status === 'pending') &&
              block.id !== ''
            ) {
              openTools.add(block.id);
            } else if (block.type === 'task' && block.status === 'running') openTasks.add(block.taskId);
            else if (block.type === 'subagent' && block.status === 'running')
              openSubagents.add(block.agentId);
          }
        }
        if (openTools.size > 0 || openTasks.size > 0 || openSubagents.size > 0) {
          const publish = (event: AgentEvent): void => {
            const item = bus.publishAgent({
              sessionId: session.id,
              adapterId: session.adapterId,
              parentSessionId: session.parentSessionId,
              event,
            });
            session.lastSeq = item.seq;
          };
          for (const toolId of openTools) publish({ type: 'tool.result', id: toolId, status: 'declined' });
          for (const taskId of openTasks) publish({ type: 'task.finished', taskId, status: 'cancelled' });
          for (const agentId of openSubagents) {
            publish({ type: 'subagent.finished', agentId, status: 'cancelled' });
          }
          const parts: string[] = [];
          if (openTools.size > 0) {
            parts.push(`${openTools.size} tool call${openTools.size === 1 ? '' : 's'} still running`);
          }
          if (openTasks.size > 0) {
            parts.push(`${openTasks.size} background task${openTasks.size === 1 ? '' : 's'} still running`);
          }
          if (openSubagents.size > 0) {
            parts.push(`${openSubagents.size} subagent${openSubagents.size === 1 ? '' : 's'} still running`);
          }
          publish({
            type: 'notice',
            level: 'warning',
            message: `marked ${parts.join(', ')} cancelled on startup — still running when the previous runtime stopped`,
          });
        }
        store.putSession(session);
      }
    },
  };
}
