/**
 * Session prompt/control methods extracted from `sessions.ts`.
 */
import type { PromptOpts } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { byRecency, matches, normalise, type SessionsOptions } from './config.ts';
import type { Sessions } from './contracts.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  knownEfforts,
} from './guards.ts';

export interface SessionTurnMethodDeps {
  readonly lifecycle: ReturnType<typeof import('./lifecycle.ts').createLifecycle>;
  readonly models: ReturnType<typeof import('./models.ts').createModelCatalog>;
  readonly queue: ReturnType<typeof import('./queue.ts').createPromptQueue>;
  readonly turns: ReturnType<typeof import('./turn.ts').createTurnRunner>;
  readonly recallRuntime: ReturnType<typeof import('../../recall-runtime.ts').createRecallRuntime>;
  readonly ctx?: SessionsOptions['ctx'];
  readonly store: SessionsOptions['store'];
  readonly bus: SessionsOptions['bus'];
  readonly registry: SessionsOptions['registry'];
  readonly getSessions: () => Sessions;
  readonly updateSetting: ReturnType<
    typeof import('./facade-helpers.ts').createFacadeHelpers
  >['updateSetting'];
  readonly resolve: ReturnType<typeof import('./facade-helpers.ts').createFacadeHelpers>['resolve'];
}

export function createSessionTurnMethods(
  deps: SessionTurnMethodDeps,
): Pick<
  Sessions,
  | 'prompt'
  | 'setModel'
  | 'models'
  | 'setMode'
  | 'setEffort'
  | 'commands'
  | 'fork'
  | 'resumeLatest'
  | 'interrupt'
  | 'steer'
> {
  const {
    lifecycle,
    models,
    queue,
    turns,
    recallRuntime,
    store,
    bus,
    registry,
    getSessions,
    updateSetting,
    resolve,
  } = deps;
  return {
    async prompt(id, promptInput, promptOpts = {}) {
      const session = lifecycle.require(id);
      const text = typeof promptInput === 'string' ? promptInput : promptInput.text;
      if (!text.trim()) throw new DirijenError('INVALID_STATE', 'prompt is empty');
      if (text.includes('\0')) {
        throw new DirijenError(
          'INVALID_STATE',
          'prompt contains a NUL byte',
          'Remove \\0 from the prompt text.',
        );
      }

      if (turns.isRunning(id) && promptOpts.onBusy === 'queue') {
        const adapter = registry.get(session.adapterId);
        if (promptOpts.model) {
          assertSelectable(adapter, promptOpts.model);
          await models.assertKnown(adapter.id, promptOpts.model);
        }
        assertTurnOptions(adapter, promptOpts, session);
        return queue.enqueue(id, text, promptOpts);
      }
      if (turns.isRunning(id) && promptOpts.onBusy === 'steer') {
        await getSessions().steer(id, text, {
          ...(promptOpts.clientRequestId ? { clientRequestId: promptOpts.clientRequestId } : {}),
          ...(promptOpts.context !== undefined ? { context: promptOpts.context } : {}),
          ...(promptOpts.recall !== undefined ? { recall: promptOpts.recall } : {}),
        });
        const live = turns.current(id);
        if (!live) throw new DirijenError('INVALID_STATE', 'the turn ended before the steer landed');
        return live;
      }

      assertPromptable(session, turns.isRunning(id));

      const adapter = registry.get(session.adapterId);
      if (promptOpts.model) {
        assertSelectable(adapter, promptOpts.model);
        await models.assertKnown(adapter.id, promptOpts.model);
      }
      assertTurnOptions(adapter, promptOpts, session);

      // The session's selected effort rides every turn that does not override
      // it — unless the harness has since told us the current model offers
      // nothing (or not that level): some models simply have no adjustable
      // thinking level, and a stale selection must never fail their turns.
      // The selection stays recorded and resumes if the model changes back.
      const knownLevels = knownEfforts(adapter, session);
      const sessionEffort = session.effort;
      const effortUsable =
        sessionEffort !== undefined &&
        (knownLevels.length === 0 || knownLevels.some((level) => level.id === sessionEffort));
      const effectiveOpts: PromptOpts =
        promptOpts.effort === undefined && effortUsable && sessionEffort !== undefined
          ? { ...promptOpts, effort: sessionEffort }
          : promptOpts;
      // Model validation can await an adapter lookup. Re-check right before
      // reserving the single-turn lock so a concurrent prompt cannot overlap.
      assertPromptable(session, turns.isRunning(id));
      const started = turns.start(session, adapter, text, effectiveOpts, {
        beforeRun: async (signal?: AbortSignal) => {
          const outcome = await recallRuntime.recallForPrompt({
            session,
            text,
            opts: effectiveOpts.recall,
            ...(effectiveOpts.context !== undefined ? { explicitContext: effectiveOpts.context } : {}),
            ...(signal !== undefined ? { signal } : {}),
          });
          const blocks = [outcome.context, effectiveOpts.referencedContext].filter(
            (block): block is string => typeof block === 'string' && block.trim() !== '',
          );
          const prefix = blocks.join('\n\n');
          return {
            ...(prefix !== '' ? { outboundText: `${prefix}\n\n${text}` } : {}),
            ...(outcome.event !== undefined ? { event: outcome.event } : {}),
          };
        },
      });
      if (promptOpts.await !== false) return started.run();

      turns.runInBackground(started);
      return started.turn;
    },

    setModel: (id, model) =>
      updateSetting({
        id,
        rawValue: model,
        field: 'model',
        reportedField: 'activeModel',
        // The window belongs to the model, not the conversation. Keeping the old
        // one after a switch makes the meter report the previous model's capacity.
        clearUsageFields: ['contextWindow'],
        // The learned effort catalogue is a per-model fact too. Keeping the
        // previous model's levels would validate (and send) the selection
        // against a list this model may not offer; clearing it defers to the
        // next setup report — or to the declared list — instead. The
        // selection itself stays recorded and resumes if it applies again.
        invalidate: (session) => {
          session.availableEfforts = [];
          delete session.activeEffort;
        },
        liveField: 'model',
        validate: async (adapter, _session, next) => {
          assertSelectable(adapter, next);
          await models.assertKnown(adapter.id, next);
        },
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.model', sessionId, model: next }, sessionId),
      }),

    models: (adapterId, modelOpts) => models.list(adapterId, modelOpts?.refresh ?? false),

    setMode: (id, permissionMode) =>
      updateSetting({
        id,
        rawValue: permissionMode,
        gate: { kind: 'capability', flag: 'modes', feature: 'switch autonomy mode' },
        field: 'permissionMode',
        reportedField: 'modeCurrent',
        liveField: 'mode',
        validate: (adapter, session, next) => assertKnownMode(adapter, next, session),
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.mode', sessionId, permissionMode: next }, sessionId),
      }),

    async setEffort(id, effort) {
      const updated = await updateSetting({
        id,
        rawValue: effort,
        gate: { kind: 'capability', flag: 'effort', feature: 'take a thinking/effort level' },
        field: 'effort',
        reportedField: 'activeEffort',
        liveField: 'effort',
        validate: (adapter, session, next) => assertKnownEffort(adapter, next, session),
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.effort', sessionId, effort: next }, sessionId),
      });
      // Keep the thought config option in step: it is the same fact wearing
      // the harness's vocabulary, and a client reading either must not see
      // the two disagree. Clearing (`null`) leaves the option's current
      // value alone — that is the harness's own report, default included.
      const next = normalise(effort);
      if (next !== null) {
        const thought = (updated.configOptions ?? []).find((option) => option.category === 'thought');
        if (thought) thought.current = next;
      }
      return updated;
    },

    commands: (id) => lifecycle.require(id).commands,

    fork(id, init = {}) {
      const { session: parent } = resolve(id, {
        kind: 'capability',
        flag: 'fork',
        feature: 'fork a session',
      });
      if (!parent.nativeId) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no native id to fork from`,
          'Run one turn first: a fork branches a conversation that exists.',
        );
      }
      const mcpServers = init.mcpServers ?? parent.mcpServers;
      const model = init.model ?? parent.model;
      const permissionMode = init.permissionMode ?? parent.permissionMode;
      const effort = init.effort ?? parent.effort;
      const child = getSessions().create({
        ...init,
        adapterId: parent.adapterId,
        cwd: parent.cwd,
        parentSessionId: parent.id,
        onNoAnswer: init.onNoAnswer ?? parent.onNoAnswer,
        ...(model !== undefined ? { model } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(mcpServers ? { mcpServers } : {}),
      });
      child.forkFrom = parent.nativeId;
      lifecycle.touch(child);
      return child;
    },

    async resumeLatest(filter = {}) {
      const newest = store
        .allSessions()
        .filter((session) => matches(session, filter))
        .sort(byRecency)[0];
      if (!newest) {
        throw new DirijenError(
          'SESSION_NOT_FOUND',
          'there is no session to continue',
          'Run a turn first, or pass a filter that matches one.',
        );
      }
      return getSessions().resume(newest.id);
    },

    async interrupt(id) {
      lifecycle.require(id);
      turns.abort(id, 'interrupted by consumer');
    },

    async steer(id, text, opts) {
      const { session, adapter } = resolve(id);
      const live = turns.current(id);
      if (!live) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no running turn to steer`,
          'Prompt the session, or use onBusy: "queue" to send it after the running turn.',
        );
      }
      if (!text.trim()) throw new DirijenError('INVALID_STATE', 'steer text is empty');
      if (text.includes('\0')) {
        throw new DirijenError(
          'INVALID_STATE',
          'steer text contains a NUL byte',
          'Remove \\0 from the steer text.',
        );
      }
      const handle = turns.handleOf(id);
      let steerWith: ((outbound: string) => Promise<void>) | null = null;
      if (handle?.steer !== undefined) {
        const steer = handle.steer.bind(handle);
        steerWith = (outbound) => steer(outbound);
      } else if (adapter.steer !== undefined) {
        const steer = adapter.steer.bind(adapter);
        steerWith = (outbound) => steer(session.id, outbound);
      }
      if (steerWith === null) {
        throw new DirijenError(
          'INVALID_STATE',
          `adapter '${adapter.id}' does not support steer`,
          'Use onBusy: "queue" to send the prompt after this turn.',
        );
      }
      // Steers are follow-ups inside a running turn, so they need the same
      // explicit session-reference context treatment as a fresh prompt.
      // Recall is fail-open: a failed/timed-out lookup still sends the steer.
      let recallOutcome: Awaited<ReturnType<typeof recallRuntime.recallForPrompt>> | undefined;
      try {
        recallOutcome = await recallRuntime.recallForPrompt({
          session,
          text,
          opts: opts?.recall,
          ...(opts?.context !== undefined ? { explicitContext: opts.context } : {}),
        });
      } catch {
        recallOutcome = undefined;
      }
      const outboundBlocks = [recallOutcome?.context, opts?.referencedContext].filter(
        (block): block is string => typeof block === 'string' && block.trim() !== '',
      );
      const outboundPrefix = outboundBlocks.join('\n\n');
      const outboundText = outboundPrefix !== '' ? `${outboundPrefix}\n\n${text}` : text;
      await steerWith(outboundText);
      // Publish the clean steer bubble BEFORE recall.applied so transcript
      // projection attaches recall metadata to the steered message (same turn),
      // not to the earlier prompt that started the turn.
      bus.publishRuntime(
        {
          type: 'steer.sent',
          sessionId: id,
          turnId: live.id,
          text,
          ...(opts?.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        },
        id,
      );
      if (recallOutcome?.event !== undefined) {
        bus.publishRuntime({ ...recallOutcome.event, sessionId: id, turnId: live.id }, id);
      }
      lifecycle.touch(session);
    },
  };
}
