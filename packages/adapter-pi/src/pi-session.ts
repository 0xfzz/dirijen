/**
 * Long-lived Pi RPC session lifecycle (`openPiSession`).
 */
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AgentEvent,
  type AgentSession,
  type Attachment,
  type Command,
  type CoreCtx,
  DirijenError,
  type RunOptions,
  type SessionLaunch,
  validCommands,
} from '@dirijen/core/adapter';
import { classifyFailureMessage, createEventQueue, isRecord, num, str } from '@dirijen/exec';
import { createPiEventState, eventsFromPiRecord, resetTurnState, thinkingConfigOption } from './pi-events.ts';
import { formatModelRef, type PiModelRef, resolveModelTarget } from './pi-models.ts';
import { uiNoticeEvents, uiRequestDraft, uiResponseFor } from './pi-ui.ts';
import { startPiRpc } from './rpc.ts';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

async function encodeAttachments(
  ctx: CoreCtx,
  cwd: string,
  attachments: readonly Attachment[] | undefined,
): Promise<Array<{ type: 'image'; data: string; mimeType: string }>> {
  if (!attachments || attachments.length === 0) return [];
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];

  for (const attachment of attachments) {
    const dataMatch = /^data:([^;,]+);base64,(.+)$/i.exec(attachment.uri);
    if (dataMatch) {
      images.push({
        type: 'image',
        mimeType: attachment.mediaType ?? dataMatch[1] ?? 'image/png',
        data: dataMatch[2] ?? '',
      });
      continue;
    }

    const path = attachment.uri.startsWith('file://')
      ? fileURLToPath(attachment.uri)
      : isAbsolute(attachment.uri)
        ? attachment.uri
        : resolve(cwd, attachment.uri);
    const bytes = await readFile(path);
    const ext = extname(path).toLowerCase();
    const mimeType = attachment.mediaType ?? MIME_BY_EXT[ext] ?? 'image/png';
    ctx.log.debug({ msg: 'encoded pi image attachment', path, mimeType, bytes: bytes.length });
    images.push({ type: 'image', data: bytes.toString('base64'), mimeType });
  }
  return images;
}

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
  return argv;
}

function buildCommands(commandsData: Record<string, unknown>): Command[] {
  const rawCommandsList = Array.isArray(commandsData.commands) ? commandsData.commands : [];
  const discovered = validCommands(
    rawCommandsList
      .filter(isRecord)
      .map((cmd) => ({
        name: str(cmd.name) ?? '',
        description: str(cmd.description) ?? '',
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
  ctx: CoreCtx,
  baseArgv: readonly string[],
  launch: SessionLaunch,
): Promise<AgentSession> {
  const argv = buildLaunchArgv(baseArgv, launch);
  const rpc = startPiRpc(ctx, argv, { cwd: launch.cwd, env: launch.env });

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
    modelsData = isRecord(rawModels) ? rawModels : {};
    levelsData = isRecord(rawLevels) ? rawLevels : {};
    commandsData = isRecord(rawCommands) ? rawCommands : {};
  } catch (error) {
    await rpc.close();
    throw error;
  }

  const nativeId = str(stateData.sessionId) ?? '';
  if (!nativeId) {
    await rpc.close();
    throw new DirijenError('INVALID_STATE', 'pi rpc did not return a sessionId from get_state');
  }

  const rawModelsList = Array.isArray(modelsData.models) ? modelsData.models : [];
  const modelCatalog = rawModelsList.map(formatModelRef).filter((m): m is PiModelRef => m !== null);
  let currentModel = formatModelRef(stateData.model);
  const availableLevels = Array.isArray(levelsData.levels)
    ? levelsData.levels.filter((lvl): lvl is string => typeof lvl === 'string')
    : [];
  const initialThinking = str(stateData.thinkingLevel) ?? availableLevels[0] ?? 'medium';
  const commands = buildCommands(commandsData);

  const eventState = createPiEventState({
    contextWindow: currentModel?.contextWindow,
    thinkingLevel: initialThinking,
    availableThinkingLevels: availableLevels,
  });

  const queue = createEventQueue<AgentEvent>();
  const nextEvent = async (): Promise<AgentEvent> => {
    const event = await queue.next();
    if (!event) throw new DirijenError('INVALID_STATE', 'pi rpc event stream closed');
    return event;
  };

  let activeAttention: RunOptions['attention'] | undefined;
  let activeTurn = false;
  let announced = false;
  let manualCompactActive = false;

  rpc.onEvent((record) => {
    if (manualCompactActive && (record.type === 'compaction_start' || record.type === 'compaction_end')) {
      return;
    }
    const events = eventsFromPiRecord(record, eventState);
    for (const ev of events) queue.push(ev);
  });

  rpc.onUiRequest((request) => {
    const noticeEvents = uiNoticeEvents(request);
    for (const ev of noticeEvents) queue.push(ev);

    const draft = uiRequestDraft(request);
    if (!draft) return;

    if (!activeAttention?.onRequest) {
      rpc.respondUi(uiResponseFor(request, { type: 'cancelled' }));
      return;
    }

    activeAttention.onRequest(draft).then(
      (outcome) => rpc.respondUi(uiResponseFor(request, outcome)),
      () => rpc.respondUi(uiResponseFor(request, { type: 'cancelled' })),
    );
  });

  void rpc.exited.then((code) => {
    if (activeTurn) {
      queue.push({
        type: 'error',
        message: `pi rpc exited with code ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      queue.push({ type: 'turn.completed', stopReason: 'error' });
    }
    // Fail after pushing turn completion so buffered events drain first, while
    // any idle waiter wakes and rejects rather than hanging forever.
    queue.fail(new DirijenError('INVALID_STATE', `pi rpc exited with code ${code}`));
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
    eventState.contextWindow = contextWindow;
  };

  async function* runCompact(customInstructions?: string): AsyncIterable<AgentEvent> {
    manualCompactActive = true;
    yield { type: 'compaction', status: 'started' };
    try {
      const payload = customInstructions ? { customInstructions } : undefined;
      const raw = await rpc.request('compact', payload);
      const result = isRecord(raw) ? raw : {};
      const tokensBefore = num(result.tokensBefore);
      const tokensAfter = num(result.estimatedTokensAfter);
      yield {
        type: 'compaction',
        status: 'completed',
        ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        ...(tokensAfter !== undefined ? { tokensAfter } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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

  return {
    nativeId,

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      activeAttention = turn.attention;
      activeTurn = true;
      resetTurnState(eventState);

      if (!announced) {
        announced = true;
        yield {
          type: 'session.started',
          sessionId: nativeId,
          cwd: launch.cwd,
          ...(currentModel ? { model: currentModel.id } : {}),
          ...(modelCatalog.length > 0
            ? {
                availableModels: modelCatalog.map((m) => ({
                  id: m.id,
                  ...(m.name ? { name: m.name } : {}),
                })),
              }
            : {}),
        };
        if (commands.length > 0) {
          yield { type: 'commands', commands };
        }
        if (eventState.thinkingLevel) {
          yield {
            type: 'config',
            options: [thinkingConfigOption(eventState.thinkingLevel, eventState.availableThinkingLevels)],
          };
        }
      }

      try {
        if (turn.model && turn.model !== currentModel?.id && turn.model !== currentModel?.rawId) {
          await applyModel(turn.model);
        }
        if (turn.effort && turn.effort !== eventState.thinkingLevel) {
          await rpc.request('set_thinking_level', { level: turn.effort });
          eventState.thinkingLevel = turn.effort;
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
        const images = await encodeAttachments(ctx, launch.cwd, turn.attachments);
        const promptResp = await rpc.request<{ disposition?: string }>('prompt', {
          message: turn.prompt,
          ...(images.length > 0 ? { images } : {}),
        });

        // Extension commands handled synchronously never trigger an agent run.
        if (isRecord(promptResp) && promptResp.disposition === 'handled') {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }

        for (;;) {
          const event = await nextEvent();
          yield event;
          if (event.type === 'turn.completed') return;
        }
      } finally {
        activeTurn = false;
        activeAttention = undefined;
      }
    },

    async steer(text: string): Promise<void> {
      if (!activeTurn) throw new DirijenError('INVALID_STATE', 'no turn is running to steer');
      await rpc.request('steer', { message: text });
    },

    async interrupt(): Promise<void> {
      if (!activeTurn) return;
      try {
        await rpc.request('abort');
      } catch {
        // Process already exited or closed while aborting.
      }
    },

    async setModel(model: string): Promise<void> {
      await applyModel(model);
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
      eventState.activeBashId = bashId;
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
        .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));

      let settled = false;
      void done.then(() => {
        settled = true;
        queue.wake();
      });

      try {
        while (!settled) {
          for (let ev = queue.shift(); ev !== undefined; ev = queue.shift()) {
            yield ev;
          }
          if (settled || queue.closed) break;
          await Promise.race([queue.wait(), done.then(() => undefined)]);
        }
        for (let ev = queue.shift(); ev !== undefined; ev = queue.shift()) {
          yield ev;
        }
      } finally {
        eventState.activeBashId = undefined;
      }

      const outcome = await done;
      if (!outcome.ok) {
        yield { type: 'tool.result', id: bashId, status: 'failed', result: outcome.error };
        return;
      }
      const data = outcome.data;
      const exitCode = num(data.exitCode);
      const cancelled = data.cancelled === true;
      const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
      yield {
        type: 'tool.result',
        id: bashId,
        status,
        result: { exitCode, output: str(data.output) ?? '' },
      };
    },

    async close(): Promise<void> {
      await rpc.close();
    },
  };
}
