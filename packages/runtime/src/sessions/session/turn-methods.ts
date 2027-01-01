/**
 * Session prompt/control methods extracted from `sessions.ts`.
 */
import type { Prompt, PromptOpts, Session, Turn } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { type AgentGate, gatePrompt, gatesPrompts } from '../gate/agent-gate.ts';
import { assertSteerable, commandPromptOpts, isSlashCommand } from './commands.ts';
import { byRecency, matches, normalise, type SessionsOptions } from './config.ts';
import type { Sessions } from './contracts.ts';
import { isEffortUsable, mirrorEffortToThoughtConfig } from './effort-projection.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  knownEfforts,
} from './guards.ts';
import { composeOutboundPrompt, validateOutboundText } from './prompt-utils.ts';
import { DIRECT_DISPATCH, type QueuedDispatch } from './queue.ts';
import type { SkillPreloadTracker } from './skill-preload.ts';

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
  readonly seedModelContextWindow: ReturnType<
    typeof import('./facade-helpers.ts').createFacadeHelpers
  >['seedModelContextWindow'];
  readonly skillPreloader?: SkillPreloadTracker;
  readonly agentGate?: AgentGate;
  readonly log?: SessionsOptions['ctx']['log'];
}

export type SessionTurnMethods = Pick<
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
> & {
  /** Internal queue-drain entrypoint preserving the `queued` preload phase. */
  promptQueued(id: string, prompt: string, opts: PromptOpts, queued: QueuedDispatch): Promise<Turn>;
};

export function createSessionTurnMethods(deps: SessionTurnMethodDeps): SessionTurnMethods {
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
    seedModelContextWindow,
    skillPreloader,
    agentGate,
    log,
  } = deps;
  const handleBusyPrompt = async (
    session: Session,
    text: string,
    promptOpts: PromptOpts,
  ): Promise<Turn | undefined> => {
    if (promptOpts.onBusy === 'queue') {
      const adapter = registry.get(session.adapterId);
      if (promptOpts.model) {
        assertSelectable(adapter, promptOpts.model);
        await models.assertKnown(adapter.id, promptOpts.model);
      }
      assertTurnOptions(adapter, promptOpts, session);
      return queue.enqueue(session.id, text, promptOpts);
    }
    if (promptOpts.onBusy !== 'steer') return undefined;
    await getSessions().steer(session.id, text, {
      ...(promptOpts.clientRequestId ? { clientRequestId: promptOpts.clientRequestId } : {}),
      ...(promptOpts.context !== undefined ? { context: promptOpts.context } : {}),
      ...(promptOpts.referencedContext !== undefined
        ? { referencedContext: promptOpts.referencedContext }
        : {}),
      ...(promptOpts.recall !== undefined ? { recall: promptOpts.recall } : {}),
    });
    const live = turns.current(session.id);
    if (!live) throw new DirijenError('INVALID_STATE', 'the turn ended before the steer landed');
    return live;
  };

  /** Skill context for one outbound text. Fail-open: the message still goes without it. */
  const preloadSkills = async (
    input: Parameters<SkillPreloadTracker['prepare']>[0],
  ): Promise<string | undefined> => {
    // Automatic context would land in a command's input, and the next prose turn can take it.
    if (skillPreloader === undefined || isSlashCommand(input.text)) return undefined;
    try {
      return (await skillPreloader.prepare(input)).context;
    } catch (error) {
      log?.warn({
        msg: `skill preload failed before ${input.phase === 'steer' ? 'steer' : 'prompt'}`,
        sessionId: input.session.id,
        error: String(error),
      });
      return undefined;
    }
  };

  const effectivePromptOpts = (
    promptOpts: PromptOpts,
    adapter: Parameters<typeof assertSelectable>[0],
    session: NonNullable<Parameters<typeof knownEfforts>[1]>,
  ): PromptOpts => {
    const knownLevels = knownEfforts(adapter, session);
    const sessionEffort = session.effort;
    return promptOpts.effort === undefined && isEffortUsable(sessionEffort, knownLevels)
      ? { ...promptOpts, effort: sessionEffort }
      : promptOpts;
  };

  const runPrompt = async (
    id: string,
    promptInput: Prompt | string,
    promptOpts: PromptOpts = {},
    queued: QueuedDispatch = DIRECT_DISPATCH,
  ): Promise<Turn> => {
    const session = lifecycle.require(id);
    const { phase } = queued;
    const submitted = typeof promptInput === 'string' ? promptInput : promptInput.text;
    validateOutboundText(submitted, 'prompt');
    const opts = commandPromptOpts(submitted, promptOpts);
    // A queue drain already passed the gate when it was accepted, and a busy steer is gated
    // by `steer()` itself; everything else passes the gate exactly once, here.
    const gatedBySteer = turns.isRunning(id) && opts.onBusy === 'steer';
    const text =
      phase === 'queued' || gatedBySteer || !gatesPrompts(agentGate)
        ? submitted
        : await gatePrompt(agentGate, {
            sessionId: session.id,
            adapterId: session.adapterId,
            cwd: session.cwd,
            ...(typeof session.model === 'string' ? { model: session.model } : {}),
            text: submitted,
            origin: 'prompt',
          });
    if (text !== submitted) validateOutboundText(text, 'prompt');

    if (turns.isRunning(id)) {
      const busy = await handleBusyPrompt(session, text, opts);
      if (busy !== undefined) return busy;
    }

    assertPromptable(session, turns.isRunning(id));

    const adapter = registry.get(session.adapterId);
    if (opts.model) {
      assertSelectable(adapter, opts.model);
      await models.assertKnown(adapter.id, opts.model);
    }
    assertTurnOptions(adapter, opts, session);

    // The session's selected effort rides every turn that does not override
    // it — unless the harness has since told us the current model offers
    // nothing (or not that level): some models simply have no adjustable
    // thinking level, and a stale selection must never fail their turns.
    // The selection stays recorded and resumes if the model changes back.
    const effectiveOpts = effectivePromptOpts(opts, adapter, session);
    // Model validation can await an adapter lookup. Re-check right before
    // reserving the single-turn lock so a concurrent prompt cannot overlap.
    assertPromptable(session, turns.isRunning(id));
    // Nothing may await between these: the prompt leaves the queue exactly when its turn exists.
    queued.assertLive();
    const started = turns.start(session, adapter, text, effectiveOpts, {
      beforeRun: async (signal?: AbortSignal) => {
        const outcome = await recallRuntime.recallForPrompt({
          session,
          text,
          opts: effectiveOpts.recall,
          ...(effectiveOpts.context !== undefined ? { explicitContext: effectiveOpts.context } : {}),
          ...(signal !== undefined ? { signal } : {}),
        });
        const skillContext = await preloadSkills({
          session,
          text,
          opts: effectiveOpts,
          phase,
          recallInjected: outcome.event?.type === 'recall.applied' || outcome.context !== undefined,
        });
        const composed = composeOutboundPrompt(text, [
          skillContext,
          outcome.context,
          effectiveOpts.referencedContext,
        ]);
        return {
          ...(composed.context !== '' ? { outboundText: composed.text } : {}),
          ...(outcome.event !== undefined ? { event: outcome.event } : {}),
        };
      },
    });
    queued.started();

    if (promptOpts.await !== false) return started.run();

    turns.runInBackground(started);
    return started.turn;
  };
  return {
    prompt: (id, promptInput, promptOpts) => runPrompt(id, promptInput, promptOpts),
    promptQueued: runPrompt,

    setModel: async (id, model) => {
      const updated = await updateSetting({
        id,
        rawValue: model,
        field: 'model',
        reportedField: 'activeModel',
        // The window belongs to the model, not the conversation. Keeping the old
        // one after a switch makes the meter report the previous model's capacity.
        clearUsageFields: ['contextWindow'],
        // The learned effort catalogue is a per-model fact too. Keeping the
        // previous model's levels would validate (and send) the selection
        // against a list this model may not offer; resetting it to UNLEARNED
        // (absent, not `[]`) defers to the next setup report — or to the
        // declared list — and lets a client re-warm the new model. The
        // selection itself stays recorded and resumes if it applies again.
        invalidate: (session) => {
          delete session.availableEfforts;
          delete session.activeEffort;
        },
        liveField: 'model',
        validate: async (adapter, _session, next) => {
          assertSelectable(adapter, next);
          await models.assertKnown(adapter.id, next);
        },
        publish: (sessionId, next) =>
          bus.publishRuntime({ type: 'session.model', sessionId, model: next }, sessionId),
      });
      // Seed the new model's window from the adapter catalogue immediately when
      // known, so the meter reflects the switch before the next turn lands.
      await seedModelContextWindow(updated);
      return updated;
    },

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
      // Keep the thought config option in step via the one effort mapping.
      mirrorEffortToThoughtConfig(updated, normalise(effort));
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

    async steer(id, steerText, opts) {
      const { session, adapter } = resolve(id);
      const live = turns.current(id);
      if (!live) {
        throw new DirijenError(
          'INVALID_STATE',
          `session '${id}' has no running turn to steer`,
          'Prompt the session, or use onBusy: "queue" to send it after the running turn.',
        );
      }
      validateOutboundText(steerText, 'steer');
      assertSteerable(steerText);
      const text = !gatesPrompts(agentGate)
        ? steerText
        : await gatePrompt(agentGate, {
            sessionId: session.id,
            adapterId: session.adapterId,
            cwd: session.cwd,
            ...(typeof session.model === 'string' ? { model: session.model } : {}),
            text: steerText,
            origin: 'steer',
          });
      if (text !== steerText) validateOutboundText(text, 'steer');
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
      const skillContext = await preloadSkills({
        session,
        text,
        ...(opts !== undefined ? { opts } : {}),
        phase: 'steer',
        ...(recallOutcome?.event?.type === 'recall.applied' || recallOutcome?.context !== undefined
          ? { recallInjected: true }
          : {}),
      });
      const composed = composeOutboundPrompt(text, [
        skillContext,
        recallOutcome?.context,
        opts?.referencedContext,
      ]);
      await steerWith(composed.text);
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
