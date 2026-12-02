/**
 * Pi RPC adapter — one long-lived `pi --mode rpc` subprocess per session.
 */
import { extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type Attachment,
  type AuthProfile,
  type AuthState,
  type Command,
  type CoreCtx,
  createCtx,
  DirijenError,
  defineAdapter,
  type Model,
  type ProbeResult,
  type RunOptions,
  type SessionLaunch,
  validCommands,
} from '@dirijen/core/adapter';
import { isRecord, num, str } from '@dirijen/exec';
import {
  createPiEventState,
  eventsFromPiRecord,
  resetTurnState,
  thinkingConfigOption,
  uiNoticeEvents,
  uiRequestDraft,
  uiResponseFor,
} from './pi-events.ts';
import { readPiHistory } from './pi-history.ts';
import { listPiMcpServers } from './pi-mcp.ts';
import { listPiSessions, piAgentDir } from './pi-sessions.ts';
import { readLfLines, startPiRpc } from './rpc.ts';

export const PI_RPC_ARGV = ['pi', '--mode', 'rpc'];

const API_KEY_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'XAI_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_BEARER_TOKEN_BEDROCK',
];

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export interface PiAdapterOptions {
  /** Override the argv used to launch Pi in RPC mode (useful for test doubles). */
  argv?: string[];
  /** Override the `CoreCtx` used for spawning and filesystem probes. */
  ctx?: CoreCtx;
}

interface PiModelRef {
  id: string;
  name?: string;
  provider?: string;
  rawId: string;
  contextWindow?: number;
}

function formatModelRef(raw: unknown): PiModelRef | null {
  if (!isRecord(raw)) return null;
  const rawId = str(raw.id);
  if (!rawId) return null;
  const provider = str(raw.provider);
  const name = str(raw.name);
  const contextWindow = num(raw.contextWindow);
  const id = provider && !rawId.includes('/') ? `${provider}/${rawId}` : rawId;
  return {
    id,
    rawId,
    ...(provider ? { provider } : {}),
    ...(name ? { name } : {}),
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
  };
}

function resolveModelTarget(
  requested: string,
  catalog: readonly PiModelRef[],
): { provider: string; modelId: string } | null {
  const byFormatted = catalog.find((m) => m.id === requested);
  if (byFormatted?.provider) return { provider: byFormatted.provider, modelId: byFormatted.rawId };

  const slash = requested.indexOf('/');
  if (slash > 0 && slash < requested.length - 1) {
    return { provider: requested.slice(0, slash), modelId: requested.slice(slash + 1) };
  }

  const byRawId = catalog.find((m) => m.rawId === requested);
  if (byRawId?.provider) return { provider: byRawId.provider, modelId: byRawId.rawId };
  return null;
}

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
    const { readFile } = await import('node:fs/promises');
    const bytes = await readFile(path);
    const ext = extname(path).toLowerCase();
    const mimeType = attachment.mediaType ?? MIME_BY_EXT[ext] ?? 'image/png';
    ctx.log.debug({ msg: 'encoded pi image attachment', path, mimeType, bytes: bytes.length });
    images.push({ type: 'image', data: bytes.toString('base64'), mimeType });
  }
  return images;
}

async function readPiVersion(ctx: CoreCtx, binary: string, env?: Record<string, string>): Promise<string> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  timer.unref();
  const child = ctx.spawn(binary, ['--version'], { env, signal: abort.signal });
  let text = '';
  try {
    for await (const line of readLfLines(child.stdout)) {
      text += `${line}\n`;
      if (text.length > 8192) break;
    }
  } catch {
    /* exited */
  } finally {
    clearTimeout(timer);
    await child.stop();
  }
  const match = /(\d+\.\d+\.\d+)/.exec(text);
  return match?.[1] ?? match?.[0] ?? 'unknown';
}

async function detectPiAuth(ctx: CoreCtx, env?: Record<string, string>): Promise<AuthState> {
  const authPath = `${piAgentDir(env)}/auth.json`;
  if (await ctx.fs.exists(authPath)) {
    try {
      const content = await ctx.fs.read(authPath);
      const parsed = JSON.parse(content) as unknown;
      if (isRecord(parsed) && Object.keys(parsed).length > 0) {
        return { state: 'authenticated', mode: 'oauth-personal' };
      }
    } catch {
      /* fall back to env var check */
    }
  }
  for (const name of API_KEY_ENV_VARS) {
    const val = env?.[name] ?? process.env[name];
    if (val && val.trim() !== '') {
      return { state: 'authenticated', mode: 'api-key' };
    }
  }
  return { state: 'unauthenticated', reason: 'no Pi credentials in auth.json or provider env vars' };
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

async function openPiSession(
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
  const commands: Command[] = discovered.some((cmd) => cmd.name === 'compact')
    ? discovered
    : [
        {
          name: 'compact',
          description: 'Compact conversation context to reduce token usage',
          input: { hint: 'optional custom instructions' },
        },
        ...discovered,
      ];

  const eventState = createPiEventState({
    contextWindow: currentModel?.contextWindow,
    thinkingLevel: initialThinking,
    availableThinkingLevels: availableLevels,
  });

  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  const emit = (event: AgentEvent): void => {
    queue.push(event);
    const resume = wake;
    wake = null;
    resume?.();
  };
  const nextEvent = async (): Promise<AgentEvent> => {
    for (;;) {
      const event = queue.shift();
      if (event) return event;
      await new Promise<void>((resolveWake) => {
        wake = resolveWake;
      });
    }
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
    for (const ev of events) emit(ev);
  });

  rpc.onUiRequest((request) => {
    const noticeEvents = uiNoticeEvents(request);
    for (const ev of noticeEvents) emit(ev);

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
      emit({
        type: 'error',
        message: `pi rpc exited with code ${code}`,
        code: 'EXIT_NONZERO',
        fatal: true,
      });
      emit({ type: 'turn.completed', stopReason: 'error' });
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
    if (parsed) {
      currentModel = parsed;
      eventState.contextWindow = parsed.contextWindow;
    } else {
      currentModel = {
        id: `${target.provider}/${target.modelId}`,
        rawId: target.modelId,
        provider: target.provider,
      };
    }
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
      yield { type: 'compaction', status: 'failed' };
      yield {
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
        failureClass: 'provider_error',
      };
    } finally {
      manualCompactActive = false;
    }
  }

  const session: AgentSession = {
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
        const resume = wake;
        wake = null;
        resume?.();
      });

      while (!settled) {
        while (queue.length > 0) {
          const ev = queue.shift();
          if (ev) yield ev;
        }
        if (settled) break;
        await new Promise<void>((resolveWake) => {
          wake = resolveWake;
        });
      }
      while (queue.length > 0) {
        const ev = queue.shift();
        if (ev) yield ev;
      }
      eventState.activeBashId = undefined;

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

  return session;
}

async function listPiModels(
  ctx: CoreCtx,
  baseArgv: readonly string[],
  env?: Record<string, string>,
): Promise<Model[]> {
  const argv = [...baseArgv, '--no-session'];
  const rpc = startPiRpc(ctx, argv, { cwd: ctx.cwd(), env });
  try {
    const raw = await rpc.request('get_available_models');
    const data = isRecord(raw) ? raw : {};
    const rows = Array.isArray(data.models) ? data.models : [];
    const seen = new Set<string>();
    const models: Model[] = [];
    for (const row of rows) {
      const ref = formatModelRef(row);
      if (!ref || seen.has(ref.id)) continue;
      seen.add(ref.id);
      models.push(ref.name ? { id: ref.id, name: ref.name } : { id: ref.id });
    }
    return models;
  } finally {
    await rpc.close();
  }
}

export function createPiAdapter(opts: PiAdapterOptions = {}): AgentAdapter {
  const baseArgv = opts.argv ?? PI_RPC_ARGV;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const auth: AuthProfile = {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: false,
  };

  return defineAdapter({
    id: 'pi',
    name: 'Pi',
    homepage: 'https://github.com/earendil-works/pi',
    tier: 'T2',
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      mcp: false,
      images: true,
      selectModel: true,
      commands: true,
      modes: false,
      cancel: true,
      structuredOutput: false,
      effort: true,
      compact: true,
      config: true,
      shell: true,
    },
    auth,
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      persistence: 'none',
    },

    async probe(env?: Record<string, string>): Promise<ProbeResult> {
      const binaryName = baseArgv[0] ?? 'pi';
      const binary = await ctx.which(binaryName);
      if (!binary) return { installed: false, reason: `'${binaryName}' is not on PATH` };
      const version = await readPiVersion(ctx, binary, env);
      const authState = await detectPiAuth(ctx, env);
      return { installed: true, binary, version, auth: authState };
    },

    async *run(runOptions: RunOptions): AsyncIterable<AgentEvent> {
      const session = await openPiSession(ctx, baseArgv, runOptions);
      const onAbort = (): void => {
        void session.interrupt?.();
      };
      runOptions.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        yield* session.send(runOptions);
      } finally {
        runOptions.signal?.removeEventListener('abort', onAbort);
        await session.close();
      }
    },

    openSession: (launch: SessionLaunch) => openPiSession(ctx, baseArgv, launch),
    listNativeSessions: (listOpts) => listPiSessions(listOpts),
    readNativeHistory: (historyOpts) => readPiHistory(historyOpts),
    listMcpServers: (listOpts) => listPiMcpServers({ cwd: listOpts.cwd, env: listOpts.env }),
    models: (env) => listPiModels(ctx, baseArgv, env),
  });
}
