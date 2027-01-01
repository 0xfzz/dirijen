/**
 * Long-lived Pi RPC session facade (`openPiSession`).
 *
 * Turn lifecycle state lives in `pi-turn-state.ts`, per-consumer queues live in
 * `pi-event-channel.ts`, pure setup lives in `pi-session-setup.ts`, and this
 * module wires them to the RPC transport and the `AgentSession` surface.
 */

import {
  classifyFailureMessage,
  classifyResumeError,
  compactCommandInput,
  isRecord,
  normalizeToolEvent,
  num,
  str,
} from '@dirijen/harness-kit';
import { errorMessage } from '@dirijen/protocol';
import {
  type AdapterCtx,
  type AgentEvent,
  type AgentSession,
  DirijenError,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';
import { preparePiPromptAttachments } from './pi-attachments.ts';
import { createPiEventRouter } from './pi-event-channel.ts';
import {
  createPiEventState,
  eventsFromPiRecord,
  piTools,
  resetTurnState,
  thinkingOptions,
} from './pi-events.ts';
import { formatModelRef, type PiModelRef, resolveModelTarget } from './pi-models.ts';
import { PI_SESSION_MCP_ENV, piSessionMcpEntries } from './pi-session-mcp.ts';
import { buildCommands, buildLaunchArgv, initialPiEvents, parseThinkingLevels } from './pi-session-setup.ts';
import { createPiTurnState } from './pi-turn-state.ts';
import { uiNoticeEvents, uiRequestDraft, uiResponseFor } from './pi-ui.ts';
import { startPiRpc } from './rpc.ts';

export interface OpenPiSessionOptions {
  /** Bound setup requests; turn and compaction calls keep their own lifecycles. */
  setupRequestMs?: number;
}

export async function openPiSession(
  ctx: AdapterCtx,
  baseArgv: readonly string[],
  launch: SessionLaunch,
  opts: OpenPiSessionOptions = {},
): Promise<AgentSession> {
  const requested = opts.setupRequestMs ?? PI_DESCRIPTOR.timeouts.setupRequestMs;
  const setupRequestMs = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : PI_DESCRIPTOR.timeouts.setupRequestMs;
  const argv = buildLaunchArgv(baseArgv, launch);
  const sessionMcp = piSessionMcpEntries(launch.mcpServers);
  const env =
    launch.env !== undefined || sessionMcp.length > 0
      ? {
          ...(launch.env ?? {}),
          ...(sessionMcp.length > 0 ? { [PI_SESSION_MCP_ENV]: JSON.stringify(sessionMcp) } : {}),
        }
      : undefined;
  const rpc = startPiRpc(ctx, argv, {
    cwd: launch.cwd,
    ...(env === undefined ? {} : { env }),
  });

  let exited = false;
  let exitCode: number | undefined;
  void rpc.exited.then((code) => {
    exited = true;
    exitCode = code;
  });

  let stateData: Record<string, unknown>;
  let modelsData: Record<string, unknown> = {};
  let levelsData: Record<string, unknown> = {};
  let commandsData: Record<string, unknown> = {};
  try {
    const rawState = await rpc.request('get_state', undefined, { timeoutMs: setupRequestMs });
    stateData = isRecord(rawState) ? rawState : {};
    const [rawModels, rawLevels, rawCommands] = await Promise.all([
      rpc.request('get_available_models', undefined, { timeoutMs: setupRequestMs }).catch(() => ({})),
      rpc
        .request('get_available_thinking_levels', undefined, { timeoutMs: setupRequestMs })
        .catch(() => ({})),
      rpc.request('get_commands', undefined, { timeoutMs: setupRequestMs }).catch(() => ({})),
    ]);
    // The optional catalog requests degrade to `{}` on failure, so a process
    // exit during them would otherwise be swallowed and return a dead handle.
    if (exited || !rpc.isOpen()) {
      throw new DirijenError(
        'INVALID_STATE',
        exited && exitCode !== undefined ? `pi rpc exited with code ${exitCode}` : 'pi rpc exited',
      );
    }
    modelsData = isRecord(rawModels) ? rawModels : {};
    levelsData = isRecord(rawLevels) ? rawLevels : {};
    commandsData = isRecord(rawCommands) ? rawCommands : {};
  } catch (error) {
    await rpc.close();
    if (launch.resume) {
      const classified = classifyResumeError(errorMessage(error), launch.resume);
      if (classified) throw classified;
    }
    throw error;
  }

  const nativeId = str(stateData['sessionId']) ?? '';
  if (!nativeId) {
    await rpc.close();
    throw new DirijenError('INVALID_STATE', 'pi rpc did not return a sessionId from get_state');
  }

  const rawModelsList = Array.isArray(modelsData['models']) ? modelsData['models'] : [];
  const modelCatalog = rawModelsList.map(formatModelRef).filter((m): m is PiModelRef => m !== null);
  let currentModel = formatModelRef(stateData['model']);
  const availableLevels = parseThinkingLevels(levelsData, []);
  const initialThinking = str(stateData['thinkingLevel']) ?? availableLevels[0] ?? 'medium';
  const commands = buildCommands(commandsData);

  const eventState = createPiEventState({
    ...(currentModel?.contextWindow === undefined ? {} : { contextWindow: currentModel.contextWindow }),
    thinkingLevel: initialThinking,
    availableThinkingLevels: availableLevels,
  });

  const router = createPiEventRouter();
  const turnState = createPiTurnState(stateData['isStreaming'] === true);
  let announced = false;
  // While a model switch is re-reading the new model's levels, the harness's
  // own `thinking_level_changed` frame may still describe the OLD level list;
  // applyModel returns the authoritative replacement event instead.
  let applyingModel = false;

  rpc.onEvent((record) => {
    const recordType = str(record['type']);
    if (!turnState.admitRecord(recordType)) return;
    const events = eventsFromPiRecord(record, eventState);
    if (applyingModel && recordType === 'thinking_level_changed') return;
    const active = router.active();
    for (const ev of events) {
      if (active?.kind === 'turn') turnState.noteTurnEvent(ev.type);
      router.publish(ev);
    }
  });

  rpc.onUiRequest((request) => {
    const noticeEvents = uiNoticeEvents(request);
    for (const ev of noticeEvents) router.publish(ev);

    const draft = uiRequestDraft(request);
    if (!draft) return;

    const active = router.active();
    const attention = active?.kind === 'turn' ? active.attention : undefined;
    if (!attention?.onRequest) {
      rpc.respondUi(uiResponseFor(request, { type: 'cancelled' }));
      return;
    }

    attention.onRequest(draft).then(
      (outcome) => rpc.respondUi(uiResponseFor(request, outcome)),
      () => rpc.respondUi(uiResponseFor(request, { type: 'cancelled' })),
    );
  });

  void rpc.exited.then((code) => {
    turnState.markExited();
    const failure = new DirijenError('INVALID_STATE', `pi rpc exited with code ${code}`);
    const channel = router.active();
    if (
      channel !== null &&
      channel.kind === 'turn' &&
      !channel.isCancelled() &&
      !turnState.activeTurnSettled()
    ) {
      channel.queue.push({
        type: 'error',
        message: `pi rpc exited with code ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      channel.queue.push({ type: 'turn.completed', stopReason: 'error' });
      turnState.markActiveTurnSettled();
      channel.queue.fail(failure);
    } else {
      router.fail(failure);
    }
  });

  const applyModel = async (requested: string): Promise<AgentEvent[]> => {
    const target = resolveModelTarget(requested, modelCatalog);
    if (!target) {
      throw new DirijenError(
        'MODEL_UNSUPPORTED',
        `pi could not resolve provider for model '${requested}'`,
        'Use provider/modelId format (e.g. openai-codex/gpt-6.1-sol).',
      );
    }
    applyingModel = true;
    try {
      return await applyModelSwitch(target);
    } finally {
      applyingModel = false;
    }
  };

  const applyModelSwitch = async (
    target: NonNullable<ReturnType<typeof resolveModelTarget>>,
  ): Promise<AgentEvent[]> => {
    const updated = await rpc.request('set_model', target);
    const parsed = formatModelRef(updated);
    // `set_model` answers are allowed to carry just the id: the window is a
    // property of the model, and the catalog we read at session setup already
    // knows it. Without this fallback every switch to a model whose answer omits
    // `contextWindow` would leave the meter with no denominator — or, if the
    // answer is unparseable, with the PREVIOUS model's denominator.
    const catalogued =
      modelCatalog.find((model) => model.id === `${target.provider}/${target.modelId}`) ??
      modelCatalog.find((model) => model.provider === target.provider && model.rawId === target.modelId);
    const id = parsed?.id ?? catalogued?.id ?? `${target.provider}/${target.modelId}`;
    const rawId = parsed?.rawId ?? catalogued?.rawId ?? target.modelId;
    const provider = parsed?.provider ?? catalogued?.provider ?? target.provider;
    const name = parsed?.name ?? catalogued?.name;
    const contextWindow = parsed?.contextWindow ?? catalogued?.contextWindow;
    currentModel = {
      id,
      rawId,
      provider,
      ...(name === undefined ? {} : { name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    };
    // Always reassign: an unknown window is an honest absence, never the old one.
    if (contextWindow === undefined) delete eventState.contextWindow;
    else eventState.contextWindow = contextWindow;
    // Thinking levels are per-model: a model without reasoning reports only
    // `off` (and Pi itself drops the level on the switch), so re-read both
    // facts and emit the replacement option list — `[]` when the new model
    // offers no adjustable level, which clears the picker instead of leaving
    // the previous model's levels selectable. The events are RETURNED to the
    // caller (core for a live switch, the turn stream for a turn override)
    // instead of being queued for a later consumer.
    const events: AgentEvent[] = [];
    try {
      const [rawLevels, rawState] = await Promise.all([
        rpc.request('get_available_thinking_levels'),
        rpc.request('get_state'),
      ]);
      eventState.availableThinkingLevels = parseThinkingLevels(rawLevels, eventState.availableThinkingLevels);
      const reported = isRecord(rawState) ? str(rawState['thinkingLevel']) : undefined;
      if (reported) eventState.thinkingLevel = reported;
      if (eventState.thinkingLevel) {
        events.push({
          type: 'config',
          options: thinkingOptions(eventState.thinkingLevel, eventState.availableThinkingLevels),
        });
      }
    } catch {
      // A failed re-read keeps the previous model's list; the next session
      // setup (or switch) re-reads it. The switch itself already succeeded.
    }
    if (eventState.contextWindow !== undefined) {
      events.push({ type: 'usage', contextWindow: eventState.contextWindow });
    }
    return events;
  };

  async function* runCompact(customInstructions?: string): AsyncIterable<AgentEvent> {
    turnState.beginManualCompact();
    yield { type: 'compaction', status: 'started' };
    try {
      const payload = customInstructions ? { customInstructions } : undefined;
      const raw = await rpc.request('compact', payload);
      const result = isRecord(raw) ? raw : {};
      const tokensBefore = num(result['tokensBefore']);
      const tokensAfter = num(result['estimatedTokensAfter']);
      yield {
        type: 'compaction',
        status: 'completed',
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        ...(tokensAfter !== undefined ? { tokensAfter } : {}),
      };
    } catch (error) {
      const message = errorMessage(error);
      yield { type: 'compaction', status: 'failed' };
      yield {
        type: 'error',
        message,
        // "Nothing to compact" is not a provider fault, and labelling it as one
        // sent the user looking at the wrong thing.
        failureClass: classifyFailureMessage(message),
      };
    } finally {
      turnState.endManualCompact();
    }
  }

  function initialEvents(): AgentEvent[] {
    return initialPiEvents({
      nativeId,
      cwd: launch.cwd,
      currentModel,
      modelCatalog,
      commands,
      eventState,
    });
  }

  return {
    nativeId,

    async bootstrap() {
      if (announced) return [];
      announced = true;
      return initialEvents();
    },

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      resetTurnState(eventState);
      const channel = router.open('turn', turn.attention);
      turnState.beginTurn();
      const cancelledCompletion = (): AgentEvent => ({
        type: 'turn.completed',
        stopReason: 'cancelled',
      });

      try {
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }
        if (!announced) {
          announced = true;
          for (const ev of initialEvents()) yield ev;
        }
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }
        // An interrupt settles the Dirijen turn before Pi's aborted run has
        // necessarily finished. Wait for Pi to become idle, otherwise its RPC
        // rejects the next prompt with "Agent is already processing...".
        if (!(await turnState.waitTurnReady(channel.cancellation, () => channel.isCancelled()))) {
          yield cancelledCompletion();
          return;
        }
        if (turn.model && turn.model !== currentModel?.id && turn.model !== currentModel?.rawId) {
          for (const event of await applyModel(turn.model)) yield event;
        }
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }
        // A level the current model does not offer is left alone: Pi accepts
        // `set_thinking_level` even for a non-reasoning model (it goes
        // nowhere), so sending a stale selection would only pretend it ran.
        if (
          turn.effort &&
          turn.effort !== eventState.thinkingLevel &&
          (eventState.availableThinkingLevels.length === 0 ||
            eventState.availableThinkingLevels.includes(turn.effort))
        ) {
          await rpc.request('set_thinking_level', { level: turn.effort });
          eventState.thinkingLevel = turn.effort;
        }
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }
        const compactInput = compactCommandInput(turn.prompt);
        if (compactInput !== undefined) {
          yield { type: 'turn.started' };
          let compactFailed = false;
          for await (const ev of runCompact(compactInput || undefined)) {
            if (ev.type === 'compaction' && ev.status === 'failed') compactFailed = true;
            yield ev;
          }
          yield { type: 'turn.completed', stopReason: compactFailed ? 'error' : 'end_turn' };
          return;
        }
        const { message, images } = await preparePiPromptAttachments(
          ctx,
          launch.cwd,
          turn.prompt,
          turn.attachments,
        );
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }
        const promptResp = await rpc.request<{ disposition?: string }>('prompt', {
          message,
          ...(images.length > 0 ? { images } : {}),
        });
        if (channel.isCancelled()) {
          yield cancelledCompletion();
          return;
        }

        // Extension commands handled synchronously never trigger an agent run.
        if (isRecord(promptResp) && promptResp.disposition === 'handled') {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }

        for (;;) {
          const event = await channel.queue.next();
          if (channel.isCancelled()) {
            yield cancelledCompletion();
            return;
          }
          if (event === undefined) {
            throw new DirijenError('INVALID_STATE', 'pi rpc event stream closed');
          }
          yield event;
          if (event.type === 'turn.completed') {
            turnState.markActiveTurnSettled();
            return;
          }
        }
      } finally {
        router.finish(channel);
      }
    },

    async steer(text: string): Promise<void> {
      const channel = router.active();
      if (channel === null || channel.kind !== 'turn' || channel.isCancelled()) {
        throw new DirijenError('INVALID_STATE', 'no turn is running to steer');
      }
      await rpc.request('steer', { message: text });
    },

    async interrupt(): Promise<void> {
      const channel = router.active();
      if (channel === null || channel.kind !== 'turn' || channel.isCancelled()) return;
      // The Pi agent turn is still alive until its aborted agent_settled
      // arrives; fence that stale completion out of the next turn.
      turnState.armStaleTurnOnInterrupt();
      router.cancel(channel);
      const task = (async () => {
        try {
          await rpc.request('abort');
        } catch {
          // Process already exited or closed while aborting.
        }
        // Real Pi responds to abort only once it is idle, but keep the event
        // barrier as the source of truth if a transport acknowledges earlier.
        await turnState.waitForIdle();
      })();
      turnState.trackAbort(task);
      try {
        await task;
      } finally {
        turnState.clearAbort(task);
      }
    },

    async setModel(model: string): Promise<AgentEvent[]> {
      return applyModel(model);
    },

    async setEffort(effort: string): Promise<void> {
      // Same leave-it rule as `send`: a level this model does not offer is
      // not sent to Pi at all (Pi would accept it and go nowhere).
      if (
        eventState.availableThinkingLevels.length > 0 &&
        !eventState.availableThinkingLevels.includes(effort)
      ) {
        return;
      }
      await rpc.request('set_thinking_level', { level: effort });
      eventState.thinkingLevel = effort;
    },

    async setConfig(id: string, value: string | boolean): Promise<void> {
      if (id !== 'thinkingLevel' || typeof value !== 'string') {
        throw new DirijenError('INVALID_STATE', `pi does not support config option '${id}'`);
      }
      await rpc.request('set_thinking_level', { level: value });
      eventState.thinkingLevel = value;
    },

    compact(): AsyncIterable<AgentEvent> {
      return runCompact();
    },

    async *shell(command: string): AsyncIterable<AgentEvent> {
      const bashId = `bash_${ctx.clock.now()}`;
      const channel = router.open('shell');
      eventState.activeBashId = bashId;
      try {
        yield normalizeToolEvent(
          {
            type: 'tool.call',
            id: bashId,
            name: 'bash',
            input: { command },
            title: command,
            kind: 'execute',
          },
          piTools,
        );
        const done = rpc
          .request('bash', { command })
          .then((res) => ({ ok: true as const, data: isRecord(res) ? res : {} }))
          .catch((err) => ({ ok: false as const, error: errorMessage(err) }));

        let settled = false;
        void done.then(() => {
          settled = true;
          channel.queue.wake();
        });

        try {
          while (!settled) {
            for (let ev = channel.queue.shift(); ev !== undefined; ev = channel.queue.shift()) {
              yield ev;
            }
            if (settled || channel.queue.closed || exited) break;
            await channel.queue.wait();
          }
          for (let ev = channel.queue.shift(); ev !== undefined; ev = channel.queue.shift()) {
            yield ev;
          }
        } finally {
          delete eventState.activeBashId;
        }

        const outcome = await done;
        if (!outcome.ok) {
          yield normalizeToolEvent(
            { type: 'tool.result', id: bashId, status: 'failed', result: outcome.error },
            piTools,
          );
          return;
        }
        const data = outcome.data;
        const exitCode = num(data['exitCode']);
        const cancelled = data['cancelled'] === true;
        const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
        yield normalizeToolEvent(
          {
            type: 'tool.result',
            id: bashId,
            status,
            name: 'bash',
            kind: 'execute',
            result: { exitCode, output: str(data['output']) ?? '' },
          },
          piTools,
        );
      } finally {
        router.finish(channel);
      }
    },

    async close(): Promise<void> {
      await rpc.close();
    },
  };
}
