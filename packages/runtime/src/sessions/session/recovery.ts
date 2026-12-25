/**
 * Boot-time session recovery extracted from `sessions.ts`.
 */
import type { Session } from '@dirijen/protocol';
import { transition } from '../../fsm.ts';
import type { SessionsOptions } from './config.ts';
import type { Sessions } from './contracts.ts';
import { createSessionEventJournal } from './event-journal.ts';
import type { Lifecycle } from './lifecycle.ts';
import { closeOpenLifetimes } from './lifetimes.ts';
import type { EventReducer } from './reducer.ts';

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
  /** Lifecycle owner for routing state recovery through the FSM + bus. */
  readonly lifecycle?: Pick<Lifecycle, 'recoverState'>;
  /** Optional reducer invoked for recovery-closed events (ignored by those events). */
  readonly reduce?: EventReducer;
}

export function createRecoveryMethods(deps: RecoveryMethodDeps): Pick<Sessions, 'recover'> {
  const { store, now, expirePending, turns, projectedMessages, bus, lifecycle, reduce } = deps;
  const journal = createSessionEventJournal({
    bus,
    ...(reduce !== undefined ? { reduce } : {}),
  });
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
          if (lifecycle !== undefined) {
            lifecycle.recoverState(session);
          } else {
            session.state = transition(session.state, 'unknown', { strict: false });
            session.updatedAt = now();
            bus.publishRuntime?.(
              { type: 'session.state', sessionId: session.id, state: session.state },
              session.id,
            );
          }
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
        const events = closeOpenLifetimes(
          { tools: openTools, tasks: openTasks, subagents: openSubagents },
          'startup',
        );
        for (const event of events) {
          journal.publishAgent({ session, adapterId: session.adapterId, event });
        }
        store.putSession(session);
      }
    },
  };
}
