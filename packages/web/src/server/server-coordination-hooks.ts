/**
 * Maps the coordination hook port onto the shared `ServerHookPipeline`.
 *
 * Before hooks preserve plugin veto reasons (including the sentinel for a veto
 * without reason so coordination falls back to its default message), while
 * after/notify hooks run through the typed pipeline helpers.
 */
import type { CoordHooksPort } from '@dirijen/coordination';
import {
  type HookPayloadMap,
  runAfter,
  runBefore,
  runNotify,
  type ServerHookPipeline,
} from '@dirijen/web-sdk/server';

type CoordBeforeHookName =
  | 'coord.beforeSpawn'
  | 'coord.beforeMessage'
  | 'coord.beforeIntegrate'
  | 'coord.beforeCancel'
  | 'coord.beforeEscalate'
  | 'coord.beforeRunCreate'
  | 'coord.beforeStateWrite'
  | 'coord.beforeStateDelete';

const COORD_VETO_WITHOUT_REASON = '\0coord-veto-without-reason';

class CoordHookVetoError extends Error {
  readonly vetoReason: string | undefined;

  constructor(vetoReason: string | undefined) {
    super(vetoReason ?? 'coord hook veto');
    this.vetoReason = vetoReason;
  }
}

export function createCoordHooks(hooks: ServerHookPipeline): CoordHooksPort {
  const runBeforeCoord = async <K extends CoordBeforeHookName>(
    hookName: K,
    payload: HookPayloadMap[K],
  ): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined> => {
    try {
      await runBefore(hooks, hookName, payload, {
        defaultCancelReason: COORD_VETO_WITHOUT_REASON,
        cancelError: (reason) =>
          new CoordHookVetoError(reason === COORD_VETO_WITHOUT_REASON ? undefined : reason),
      });
      return undefined;
    } catch (error) {
      if (error instanceof CoordHookVetoError) {
        return {
          cancel: true,
          ...(error.vetoReason !== undefined ? { reason: error.vetoReason } : {}),
        };
      }
      throw error;
    }
  };

  return {
    beforeSpawn: (payload) =>
      runBeforeCoord('coord.beforeSpawn', {
        input: { ...payload.input },
        resolved: payload.resolved,
        rootId: payload.rootId,
      }),
    afterSpawn: async (payload) => {
      await runAfter(hooks, 'coord.afterSpawn', { participant: payload.participant });
    },
    beforeDispatch: async (payload) => {
      const hooked = await runBefore(hooks, 'coord.beforeDispatch', {
        input: { ...payload.input },
        brief: payload.brief,
      });
      return hooked.brief !== payload.brief ? { brief: hooked.brief } : undefined;
    },
    beforeWake: async (payload) => {
      const hooked = await runBefore(hooks, 'coord.beforeWake', {
        target: payload.target,
        text: payload.text,
        messageIds: payload.messageIds,
      });
      return hooked.text !== payload.text ? { text: hooked.text } : undefined;
    },
    beforeSettle: async (payload) => {
      const hooked = await runBefore(hooks, 'coord.beforeSettle', {
        participant: payload.participant,
        report: { outcome: payload.report.outcome, summary: payload.report.summary },
        summary: payload.report.summary,
      });
      const summary = hooked.summary ?? payload.report.summary;
      return summary !== payload.report.summary ? { summary } : undefined;
    },
    beforeMessage: (payload) => runBeforeCoord('coord.beforeMessage', { input: { ...payload.input } }),
    afterMessage: async (payload) => {
      await runAfter(hooks, 'coord.afterMessage', { message: payload.message });
    },
    beforeIntegrate: (payload) =>
      runBeforeCoord('coord.beforeIntegrate', {
        participant: payload.participant,
        lease: payload.lease,
        strategy: payload.strategy,
      }),
    afterIntegrate: async (payload) => {
      await runAfter(hooks, 'coord.afterIntegrate', {
        participant: payload.participant,
        lease: payload.lease,
        strategy: payload.strategy,
        status: payload.status,
      });
    },
    onSettled: async (payload) => {
      await runNotify(hooks, 'coord.onSettled', {
        participant: payload.participant,
        source: payload.source,
      });
    },
    beforeCancel: (payload) =>
      runBeforeCoord('coord.beforeCancel', {
        participant: payload.participant,
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
        ...(payload.cascade !== undefined ? { cascade: payload.cascade } : {}),
      }),
    afterCancel: async (payload) => {
      await runAfter(hooks, 'coord.afterCancel', {
        participant: payload.participant,
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      });
    },
    beforeEscalate: (payload) =>
      runBeforeCoord('coord.beforeEscalate', {
        participant: payload.participant,
        request: payload.request,
      }),
    beforeRunCreate: (payload) => runBeforeCoord('coord.beforeRunCreate', { input: { ...payload.input } }),
    afterRunCreate: async (payload) => {
      await runAfter(hooks, 'coord.afterRunCreate', { run: payload.run });
    },
    onRunClosed: async (payload) => {
      await runNotify(hooks, 'coord.onRunClosed', { run: payload.run });
    },
    afterDelegationCreated: async (payload) => {
      await runNotify(hooks, 'delegation.created', { delegation: payload.delegation });
    },
    onDelegationSettled: async (payload) => {
      await runNotify(hooks, 'delegation.settled', { delegation: payload.delegation });
    },
    beforeStateWrite: (payload) => runBeforeCoord('coord.beforeStateWrite', { ...payload }),
    afterStateWrite: async (payload) => {
      await runAfter(hooks, 'coord.afterStateWrite', { entry: payload.entry });
    },
    beforeStateDelete: (payload) => runBeforeCoord('coord.beforeStateDelete', { ...payload }),
    afterStateDelete: async (payload) => {
      await runAfter(hooks, 'coord.afterStateDelete', { ...payload });
    },
  };
}
