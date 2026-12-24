/**
 * Long-lived Pi RPC session lifecycle (`openPiSession`).
 */

import {
  classifyFailureMessage,
  classifyResumeError,
  createEventQueue,
  type EventQueue,
  isRecord,
  num,
  str,
} from '@dirijen/harness-kit';
import { errorMessage } from '@dirijen/protocol';
import {
  type AdapterCtx,
  type AgentEvent,
  type AgentSession,
  type Command,
  DirijenError,
  type RunOptions,
  type SessionLaunch,
  validCommands,
} from '@dirijen/protocol/adapter';
import { preparePiPromptAttachments } from './pi-attachments.ts';
import { createPiEventState, eventsFromPiRecord, resetTurnState, thinkingOptions } from './pi-events.ts';
import { formatModelRef, type PiModelRef, resolveModelTarget } from './pi-models.ts';
import { uiNoticeEvents, uiRequestDraft, uiResponseFor } from './pi-ui.ts';
import { startPiRpc } from './rpc.ts';

function buildLaunchArgv(baseArgv: readonly string[], launch: SessionLaunch): string[] {
  const argv = [...baseArgv];
  if (launch.fork) {
    argv.push('--fork', launch.fork);
  } else if (launch.resume) {
    argv.push('--session', launch.resume);
  }
  if (launch.model) {
    argv.push('--model', launch.model);
  }
  if (launch.permissionMode === 'bypass' && !argv.includes('--approve')) {
    argv.push('--approve');
  }
  return argv;
}

function buildCommands(commandsData: Record<string, unknown>): Command[] {
  const rawCommandsList = Array.isArray(commandsData['commands']) ? commandsData['commands'] : [];
  const discovered = validCommands(
    rawCommandsList
      .filter(isRecord)
      .map((cmd) => ({
        name: str(cmd['name']) ?? '',
        description: str(cmd['description']) ?? '',
      }))
      .filter((cmd) => cmd.name !== ''),
  );
  // Pi's RPC `get_commands` omits built-in TUI commands like `/compact`; expose
  // `/compact` here so both the `/` menu and `sessions.compact()` can run it.
  return discovered.some((cmd) => cmd.name === 'compact')
    ? discovered
    : [
        {
          name: 'compact',
          description: 'Compact conversation context to reduce token usage',
          input: { hint: 'optional custom instructions' },
        },
        ...discovered,
      ];
}

export async function openPiSession(
  ctx: AdapterCtx,
  baseArgv: readonly string[],
  launch: SessionLaunch,
): Promise<AgentSession> {
  const argv = buildLaunchArgv(baseArgv, launch);
  const rpc = startPiRpc(ctx, argv, {
    cwd: launch.cwd,
    ...(launch.env === undefined ? {} : { env: launch.env }),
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
    const rawState = await rpc.request('get_state');
    stateData = isRecord(rawState) ? rawState : {};
    const [rawModels, rawLevels, rawCommands] = await Promise.all([
      rpc.request('get_available_models').catch(() => ({})),
      rpc.request('get_available_thinking_levels').catch(() => ({})),
      rpc.request('get_commands').catch(() => ({})),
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
  const availableLevels = Array.isArray(levelsData['levels'])
    ? levelsData['levels'].filter((lvl): lvl is string => typeof lvl === 'string')
    : [];
  const initialThinking = str(stateData['thinkingLevel']) ?? availableLevels[0] ?? 'medium';
  const commands = buildCommands(commandsData);

  const eventState = createPiEventState({
    ...(currentModel?.contextWindow === undefined ? {} : { contextWindow: currentModel.contextWindow }),
    thinkingLevel: initialThinking,
    availableThinkingLevels: availableLevels,
  });

  type ChannelKind = 'turn' | 'shell';
  interface EventChannel {
    kind: ChannelKind;
    queue: EventQueue<AgentEvent>;
    attention: RunOptions['attention'] | undefined;
    cancelled: boolean;
    started: boolean;
    settled: boolean;
  }
  const idleQueue = createEventQueue<AgentEvent>();
  let activeChannel: EventChannel | null = null;
  // After interrupt, Pi's aborted turn may still emit its `agent_settled` (and
  // trailing frames) before it starts the next prompt. Drop those stale frames
  // instead of feeding them to the next turn's channel: a late abort
  // settlement must not complete (or cancel) the following prompt.
  let discardStaleTurn = false;
  let announced = false;
  let manualCompactActive = false;

  const publishEvent = (event: AgentEvent): void => {
    if (activeChannel !== null) activeChannel.queue.push(event);
    else idleQueue.push(event);
  };

  const cancelChannel = (channel: EventChannel): void => {
    if (channel.cancelled) return;
    channel.cancelled = true;
    if (activeChannel === channel) activeChannel = null;
    channel.queue.close();
    while (channel.queue.shift() !== undefined) {
      // Discard events buffered for the abandoned turn.
    }
  };

  const finishChannel = (channel: EventChannel): void => {
    if (channel.cancelled) return;
    if (activeChannel === channel) activeChannel = null;
    // Keep frames that landed just after turn.completed for the next consumer,
    // matching the old shared-queue behavior without letting old turns leak
    // into new ones.
    for (let ev = channel.queue.shift(); ev !== undefined; ev = channel.queue.shift()) {
      if (activeChannel !== null) activeChannel.queue.push(ev);
      else idleQueue.push(ev);
    }
    channel.queue.close();
  };

  const openChannel = (kind: ChannelKind, attention?: RunOptions['attention']): EventChannel => {
    if (activeChannel !== null) cancelChannel(activeChannel);
    const channel: EventChannel = {
      kind,
      queue: createEventQueue<AgentEvent>(),
      attention,
      cancelled: false,
      started: false,
      settled: false,
    };
    for (let ev = idleQueue.shift(); ev !== undefined; ev = idleQueue.shift()) {
      channel.queue.push(ev);
    }
    activeChannel = channel;
    return channel;
  };

  rpc.onEvent((record) => {
    if (
      manualCompactActive &&
      (record['type'] === 'compaction_start' || record['type'] === 'compaction_end')
    ) {
      return;
    }
    if (discardStaleTurn) {
      const type = record['type'];
      if (type === 'agent_settled') {
        discardStaleTurn = false;
        return;
      }
      if (type !== 'agent_start') return;
      discardStaleTurn = false;
    }
    const events = eventsFromPiRecord(record, eventState);
    for (const ev of events) {
      if (ev.type === 'turn.started' && activeChannel?.kind === 'turn') activeChannel.started = true;
      if (ev.type === 'turn.completed' && activeChannel?.kind === 'turn') activeChannel.settled = true;
      publishEvent(ev);
    }
  });

  rpc.onUiRequest((request) => {
    const noticeEvents = uiNoticeEvents(request);
    for (const ev of noticeEvents) publishEvent(ev);

    const draft = uiRequestDraft(request);
    if (!draft) return;

    const attention = activeChannel?.kind === 'turn' ? activeChannel.attention : undefined;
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
    const failure = new DirijenError('INVALID_STATE', `pi rpc exited with code ${code}`);
    const channel = activeChannel;
    if (channel !== null && channel.kind === 'turn' && !channel.cancelled && !channel.settled) {
      channel.queue.push({
        type: 'error',
        message: `pi rpc exited with code ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      channel.queue.push({ type: 'turn.completed', stopReason: 'error' });
      channel.settled = true;
      channel.queue.fail(failure);
    } else if (channel !== null) {
      channel.queue.fail(failure);
    } else {
      idleQueue.fail(failure);
    }
  });

  const applyModel = async (requested: string): Promise<void> => {
    const target = resolveModelTarget(requested, modelCatalog);
    if (!target) {
      throw new DirijenError(
        'MODEL_UNSUPPORTED',
        `pi could not resolve provider for model '${requested}'`,
        'Use provider/modelId format (e.g. openai-codex/gpt-6.1-sol).',
      );
    }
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
    // facts and publish the replacement option list — `[]` when the new
    // model offers no adjustable level, which clears the picker instead of
    // leaving the previous model's levels selectable.
    try {
      const [rawLevels, rawState] = await Promise.all([
        rpc.request('get_available_thinking_levels'),
        rpc.request('get_state'),
      ]);
      const levels =
        isRecord(rawLevels) && Array.isArray(rawLevels['levels'])
          ? rawLevels['levels'].filter((lvl): lvl is string => typeof lvl === 'string')
          : eventState.availableThinkingLevels;
      eventState.availableThinkingLevels = levels;
      const reported = isRecord(rawState) ? str(rawState['thinkingLevel']) : undefined;
      if (reported) eventState.thinkingLevel = reported;
      if (eventState.thinkingLevel) {
        publishEvent({
          type: 'config',
          options: thinkingOptions(eventState.thinkingLevel, eventState.availableThinkingLevels),
        });
      }
    } catch {
      // A failed re-read keeps the previous model's list; the next session
      // setup (or switch) re-reads it. The switch itself already succeeded.
    }
  };

  async function* runCompact(customInstructions?: string): AsyncIterable<AgentEvent> {
    manualCompactActive = true;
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
      manualCompactActive = false;
    }
  }

  function initialEvents(): AgentEvent[] {
    const events: AgentEvent[] = [
      {
        type: 'session.started',
        sessionId: nativeId,
        cwd: launch.cwd,
        ...(currentModel ? { model: currentModel.id } : {}),
        ...(modelCatalog.length > 0
          ? {
              availableModels: modelCatalog.map((m) => ({
                id: m.id,
                ...(m.name ? { name: m.name } : {}),
                ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
              })),
            }
          : {}),
      },
    ];
    if (commands.length > 0) {
      events.push({ type: 'commands', commands });
    }
    if (eventState.thinkingLevel) {
      events.push({
        type: 'config',
        options: thinkingOptions(eventState.thinkingLevel, eventState.availableThinkingLevels),
      });
    }
    if (eventState.contextWindow !== undefined) {
      events.push({ type: 'usage', contextWindow: eventState.contextWindow });
    }
    return events;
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
      const channel = openChannel('turn', turn.attention);
      const cancelledCompletion = (): AgentEvent => ({
        type: 'turn.completed',
        stopReason: 'cancelled',
      });

      try {
        if (channel.cancelled) {
          yield cancelledCompletion();
          return;
        }
        if (!announced) {
          announced = true;
          for (const ev of initialEvents()) yield ev;
        }
        if (channel.cancelled) {
          yield cancelledCompletion();
          return;
        }
        if (turn.model && turn.model !== currentModel?.id && turn.model !== currentModel?.rawId) {
          await applyModel(turn.model);
        }
        if (channel.cancelled) {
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
        if (channel.cancelled) {
          yield cancelledCompletion();
          return;
        }
        const compactMatch = /^\/compact(?:\s+([\s\S]+))?$/i.exec(turn.prompt.trim());
        if (compactMatch) {
          yield { type: 'turn.started' };
          let compactFailed = false;
          for await (const ev of runCompact(compactMatch[1]?.trim() || undefined)) {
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
        if (channel.cancelled) {
          yield cancelledCompletion();
          return;
        }
        const promptResp = await rpc.request<{ disposition?: string }>('prompt', {
          message,
          ...(images.length > 0 ? { images } : {}),
        });
        if (channel.cancelled) {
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
          if (channel.cancelled) {
            yield cancelledCompletion();
            return;
          }
          if (event === undefined) {
            throw new DirijenError('INVALID_STATE', 'pi rpc event stream closed');
          }
          yield event;
          if (event.type === 'turn.completed') {
            channel.settled = true;
            return;
          }
        }
      } finally {
        finishChannel(channel);
      }
    },

    async steer(text: string): Promise<void> {
      const channel = activeChannel;
      if (channel === null || channel.kind !== 'turn' || channel.cancelled) {
        throw new DirijenError('INVALID_STATE', 'no turn is running to steer');
      }
      await rpc.request('steer', { message: text });
    },

    async interrupt(): Promise<void> {
      const channel = activeChannel;
      if (channel === null || channel.kind !== 'turn' || channel.cancelled) return;
      // The Pi agent turn is still alive until its aborted agent_settled
      // arrives; fence that stale completion out of the next turn.
      if (!channel.settled) discardStaleTurn = true;
      cancelChannel(channel);
      try {
        await rpc.request('abort');
      } catch {
        // Process already exited or closed while aborting.
      }
    },

    async setModel(model: string): Promise<void> {
      await applyModel(model);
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
      const bashId = `bash_${Date.now()}`;
      const channel = openChannel('shell');
      eventState.activeBashId = bashId;
      try {
        yield {
          type: 'tool.call',
          id: bashId,
          name: 'bash',
          input: { command },
          title: command,
          kind: 'execute',
        };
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
          yield { type: 'tool.result', id: bashId, status: 'failed', result: outcome.error };
          return;
        }
        const data = outcome.data;
        const exitCode = num(data['exitCode']);
        const cancelled = data['cancelled'] === true;
        const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
        yield {
          type: 'tool.result',
          id: bashId,
          status,
          result: { exitCode, output: str(data['output']) ?? '' },
        };
      } finally {
        finishChannel(channel);
      }
    },

    async close(): Promise<void> {
      await rpc.close();
    },
  };
}
