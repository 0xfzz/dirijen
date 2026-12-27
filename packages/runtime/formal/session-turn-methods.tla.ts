/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/turn-methods.ts`
 * (`createSessionTurnMethods`: prompt validation/locking/queue/steer, model/
 * mode/effort settings, fork, resumeLatest, interrupt, steer routing) with fake
 * lifecycle/queue/turns/recall/store/session ports.
 *
 * State: scenario preset and pass/fail result.
 * Bounds: 19 scenarios covering prompt success/background/model validation/
 * invalid text/busy queue/busy steer/blocked, settings, fork missing/native,
 * resumeLatest filter/no-match, interrupt, handle steer, fail-open steer,
 * steer refusals, and prompt/steer skill-preload success and fail-open paths.
 * Properties: prompt gates hold before reservation and re-check after async
 * model validation; busy queue/steer routes exactly once; effective effort and
 * recall context are composed in order; skill preload context (when present) is
 * prepended before recall/reference context and receives the recall-injected
 * flag, while a failing preloader warns and falls back to recall/original text;
 * settings pass the right updateSetting contracts, reset learned effort levels
 * to the unlearned absence, and seed the catalogue window after a model switch;
 * fork copies parent launch fields and rejects non-native parents; resumeLatest
 * picks the newest matching session or rejects; steer prefers handle over
 * adapter, fails open recall, publishes clean steer before recall event,
 * prepends skill context when present, and refuses missing/blank/NUL/unsupported.
 * Exclusions: real guards/guard catalogues (`guards.tla.ts`), store/turn
 * internals, adapter processes, exact error sentences.
 * @covers packages/runtime/src/sessions/session/turn-methods.ts
 */
import type { AgentAdapter, Session, Turn } from '@dirijen/protocol';
import { createSessionTurnMethods } from '../src/sessions/session/turn-methods.ts';

type TurnScenario =
  | 'prompt_success'
  | 'prompt_await_false'
  | 'prompt_busy_queue'
  | 'prompt_busy_steer'
  | 'prompt_invalid_text'
  | 'prompt_blocked'
  | 'prompt_model_error'
  | 'settings'
  | 'fork_missing_native'
  | 'fork_ok'
  | 'resume_latest'
  | 'interrupt'
  | 'steer_handle'
  | 'steer_adapter_failopen'
  | 'steer_errors'
  | 'prompt_skill_preload'
  | 'prompt_skill_failopen'
  | 'steer_skill_preload'
  | 'steer_skill_failopen';

let scenario: TurnScenario = 'prompt_success';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseTurnScenario = (next: TurnScenario) => {
  scenario = next;
  outcome = 'idle';
};

const errorCode = (error: unknown): string | undefined => (error as { code?: string }).code;

const makeHarness = () => {
  const events: string[] = [];
  const calls = {
    modelChecks: [] as Array<[string, string]>,
    modelLists: [] as Array<[string, boolean]>,
    recallCalls: [] as Array<Record<string, unknown>>,
    starts: [] as Array<Record<string, unknown>>,
    queue: [] as Array<Record<string, unknown>>,
    background: [] as unknown[],
    abort: [] as Array<[string, string]>,
    live: [] as Array<[string, string, string]>,
    sessionSteer: [] as Array<Record<string, unknown>>,
    creates: [] as Array<Record<string, unknown>>,
    resumes: [] as string[],
    settings: [] as Array<Record<string, unknown>>,
    publish: [] as Array<Record<string, unknown>>,
    handleSteer: [] as string[],
    adapterSteer: [] as Array<[string, string]>,
    touches: [] as string[],
    requires: [] as string[],
    skillCalls: [] as Array<Record<string, unknown>>,
    logWarns: [] as string[],
    seeds: [] as string[],
  };
  let running =
    scenario === 'prompt_busy_queue' ||
    scenario === 'prompt_busy_steer' ||
    (scenario === 'prompt_blocked' && true);
  let live: Turn | undefined = { id: 't1' } as Turn;
  const session = {
    id: 's1',
    adapterId: 'a1',
    parentSessionId: 'p0',
    cwd: '/work',
    title: 'Parent',
    state: scenario === 'prompt_blocked' ? 'blocked' : 'idle',
    nativeId: scenario === 'fork_missing_native' ? null : 'n1',
    forkFrom: null,
    commands: [{ name: 'c1', description: 'cmd' }],
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'auto', name: 'Auto' },
    ],
    availableEfforts: [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ],
    activeEffort: 'low',
    mcpServers: [{ name: 'parent-mcp', transport: 'stdio', command: 'node' }],
    model: 'pmodel',
    permissionMode: 'ask',
    effort: 'high',
    configOptions: [
      {
        id: 'thought',
        name: 'Thinking',
        type: 'select',
        category: 'thought',
        current: 'low',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
    taskId: undefined,
    onNoAnswer: 'deny',
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    preAuthorize: null,
  } as unknown as Session;

  const adapter = {
    id: 'a1',
    name: 'Adapter',
    attention: { structured: true },
    capabilities: {
      selectModel: true,
      modes: true,
      effort: true,
      fork: true,
      images: true,
      structuredOutput: true,
      mcp: true,
    },
    permissionModes: () => [
      { id: 'ask', name: 'Ask' },
      { id: 'auto', name: 'Auto' },
    ],
    effortLevels: () => [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ],
    ...(scenario === 'steer_handle' ||
    scenario === 'steer_adapter_failopen' ||
    scenario === 'prompt_busy_steer' ||
    scenario === 'steer_skill_preload' ||
    scenario === 'steer_skill_failopen'
      ? {
          steer: async (id: string, text: string) => {
            calls.adapterSteer.push([id, text]);
          },
        }
      : {}),
  } as unknown as AgentAdapter;

  const models = {
    assertKnown: async (adapterId: string, model: string) => {
      calls.modelChecks.push([adapterId, model]);
      if (model === 'bad') throw Object.assign(new Error('unknown model'), { code: 'MODEL_UNKNOWN' });
    },
    list: async (adapterId: string, refresh: boolean) => {
      calls.modelLists.push([adapterId, refresh]);
      return [{ id: 'm1' }];
    },
  };

  const recallRuntime = {
    recallForPrompt: async (input: Record<string, unknown>) => {
      calls.recallCalls.push(input);
      if (scenario === 'steer_adapter_failopen') throw new Error('recall failed');
      if (scenario === 'prompt_success') {
        return {
          context: 'recalled',
          event: {
            type: 'recall.applied',
            query: 'q',
            scope: 'cwd',
            references: [],
            latencyMs: 1,
            redactionCount: 0,
            injected: true,
          },
        };
      }
      if (scenario === 'steer_handle') {
        return {
          context: 'ctx',
          event: {
            type: 'recall.applied',
            query: 'q',
            scope: 'cwd',
            references: [],
            latencyMs: 1,
            redactionCount: 0,
            injected: true,
          },
        };
      }
      if (scenario === 'steer_skill_preload' || scenario === 'steer_skill_failopen') {
        return { context: 'ctx' };
      }
      if (scenario === 'prompt_skill_preload' || scenario === 'prompt_skill_failopen') {
        return { context: 'recalled' };
      }
      return {};
    },
  };

  const startedTurn = {
    turn: { id: 't1' } as Turn,
    run: async () => {
      events.push('run');
      return { id: 't1' } as Turn;
    },
  };

  const turns = {
    isRunning: () => running,
    current: () => live,
    start: (
      startedSession: Session,
      startedAdapter: AgentAdapter,
      text: string,
      opts: Record<string, unknown>,
      recallCallback: Record<string, unknown>,
    ) => {
      calls.starts.push({ session: startedSession, adapter: startedAdapter, text, opts, recallCallback });
      return startedTurn;
    },
    runInBackground: (started: unknown) => {
      calls.background.push(started);
      events.push('background');
    },
    abort: (id: string, reason: string) => {
      calls.abort.push([id, reason]);
    },
    applyLive: async (id: string, field: string, value: string) => {
      calls.live.push([id, field, value]);
    },
    handleOf: () =>
      scenario === 'steer_handle' || scenario === 'steer_skill_preload' || scenario === 'steer_skill_failopen'
        ? {
            steer: async (outbound: string) => {
              calls.handleSteer.push(outbound);
            },
          }
        : undefined,
  };

  const queue = {
    enqueue: async (id: string, text: string, opts: Record<string, unknown>) => {
      calls.queue.push({ id, text, opts });
      return { id: 'queued' } as Turn;
    },
  };

  const otherSessions: Session[] = [
    {
      id: 's2',
      adapterId: 'a2',
      cwd: '/work',
      updatedAt: 5,
      state: 'idle',
      pendingAttention: [],
      parentSessionId: null,
    } as unknown as Session,
    {
      id: 's3',
      adapterId: 'a2',
      cwd: '/work',
      updatedAt: 3,
      state: 'idle',
      pendingAttention: [],
      parentSessionId: null,
    } as unknown as Session,
  ];

  const getSessions = () => ({
    steer: async (id: string, text: string, opts: Record<string, unknown>) => {
      calls.sessionSteer.push({ id, text, opts });
    },
    create: (init: Record<string, unknown>) => {
      calls.creates.push(init);
      return {
        ...init,
        id: 's2',
        state: 'starting',
        nativeId: null,
        forkFrom: null,
      } as unknown as Session;
    },
    resume: async (id: string) => {
      calls.resumes.push(id);
      return { id, state: 'idle' } as unknown as Session;
    },
  });

  const updateSetting = async (input: Record<string, unknown>) => {
    calls.settings.push(input);
    if (typeof input['validate'] === 'function') {
      await (input['validate'] as (adapter: AgentAdapter, session: Session, next: string) => Promise<void>)(
        adapter,
        session,
        input['rawValue'] as string,
      );
    }
    const raw = input['rawValue'] as string | null;
    const next = raw === null || raw.trim() === '' ? null : raw.trim();
    const field = input['field'] as 'model' | 'permissionMode' | 'effort';
    if (next === null) delete (session as unknown as Record<string, unknown>)[field];
    else (session as unknown as Record<string, unknown>)[field] = next;
    if (typeof input['invalidate'] === 'function') {
      (input['invalidate'] as (s: Session) => void)(session);
    }
    if (typeof input['publish'] === 'function') {
      (input['publish'] as (id: string, value: string | null) => void)(session.id, next);
    }
    calls.touches.push(session.id);
    return session;
  };

  const lifecycle = {
    require: (id: string) => {
      calls.requires.push(id);
      if (id !== 's1') throw Object.assign(new Error('no session'), { code: 'SESSION_NOT_FOUND' });
      return session;
    },
    touch: (touched: Session) => {
      calls.touches.push(touched.id);
    },
  };
  const store = {
    allSessions: () => [session, ...otherSessions],
  };
  const bus = {
    publishRuntime: (event: Record<string, unknown>) => {
      calls.publish.push(event);
      events.push(`publish:${String(event['type'])}`);
    },
  };
  const registry = { get: () => adapter };
  const resolve = (id: string) => {
    const resolvedSession = lifecycle.require(id);
    return { session: resolvedSession, adapter };
  };

  const skillPreloadActive =
    scenario === 'prompt_skill_preload' ||
    scenario === 'prompt_skill_failopen' ||
    scenario === 'steer_skill_preload' ||
    scenario === 'steer_skill_failopen';
  const skillPreloader = skillPreloadActive
    ? {
        prepare: async (input: Record<string, unknown>) => {
          calls.skillCalls.push(input);
          if (scenario === 'prompt_skill_failopen' || scenario === 'steer_skill_failopen') {
            throw new Error('synthetic skill preload failure');
          }
          return {
            context: 'skill',
            injected: ['dirijen-agent'],
            indexInjected: true,
            digests: {},
          };
        },
        reset: () => {},
        clear: () => {},
        injectedDigests: () => ({}),
      }
    : undefined;
  const log = {
    warn: (entry: Record<string, unknown>) => {
      calls.logWarns.push(String(entry['msg']));
    },
  };

  const methods = createSessionTurnMethods({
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
    seedModelContextWindow: async (seededSession: Session) => {
      calls.seeds.push(seededSession.id);
    },
    ...(skillPreloader !== undefined ? { skillPreloader } : {}),
    log,
  } as never);

  return {
    methods,
    calls,
    events,
    session,
    adapter,
    setRunning: (next: boolean) => {
      running = next;
    },
    setLive: (next: Turn | undefined) => {
      live = next;
    },
    startedTurn,
  };
};

export const runTurnScenario = async () => {
  let ok = true;
  const h = makeHarness();
  const expectCode = async (fn: () => Promise<unknown>, code: string): Promise<boolean> => {
    try {
      await fn();
      return false;
    } catch (error) {
      return errorCode(error) === code;
    }
  };

  try {
    if (scenario === 'prompt_success') {
      const result = await h.methods.prompt('s1', 'hello', {
        model: 'm2',
        context: [{ sessionId: 's1' }],
        referencedContext: 'ref',
        recall: { maxTokens: 200 },
      });
      const start = h.calls.starts[0] as {
        text?: string;
        opts?: Record<string, unknown>;
        recallCallback?: { beforeRun?: (signal?: AbortSignal) => Promise<Record<string, unknown>> };
        session?: Session;
        adapter?: AgentAdapter;
      };
      const before = await start?.recallCallback?.beforeRun?.(undefined);
      ok =
        (result as unknown as { id?: string }).id === 't1' &&
        start?.text === 'hello' &&
        start?.session === h.session &&
        start?.adapter === h.adapter &&
        start?.opts?.['effort'] === 'high' &&
        JSON.stringify(start?.opts?.['context']) === JSON.stringify([{ sessionId: 's1' }]) &&
        start?.opts?.['model'] === 'm2' &&
        h.calls.modelChecks[0]?.[0] === 'a1' &&
        h.calls.modelChecks[0]?.[1] === 'm2' &&
        JSON.stringify(h.calls.recallCalls[0]?.['explicitContext']) ===
          JSON.stringify([{ sessionId: 's1' }]) &&
        before?.['outboundText'] === 'recalled\n\nref\n\nhello' &&
        (before?.['event'] as { type?: string } | undefined)?.type === 'recall.applied' &&
        h.events.includes('run');
    } else if (scenario === 'prompt_await_false') {
      const result = await h.methods.prompt('s1', 'hello', { await: false });
      const runCount = h.events.filter((entry) => entry === 'run').length;
      ok =
        (result as unknown as { id?: string }).id === 't1' &&
        h.calls.background.length === 1 &&
        runCount === 0 &&
        h.events.includes('background');
    } else if (scenario === 'prompt_busy_queue') {
      const result = await h.methods.prompt('s1', 'later', { onBusy: 'queue' });
      const emptyRejected = await expectCode(
        () => h.methods.prompt('s1', '   ', { onBusy: 'queue' }),
        'INVALID_STATE',
      );
      ok =
        (result as unknown as { id?: string }).id === 'queued' &&
        h.calls.queue.length === 1 &&
        h.calls.queue[0]?.['text'] === 'later' &&
        h.calls.starts.length === 0 &&
        emptyRejected;
    } else if (scenario === 'prompt_busy_steer') {
      const result = await h.methods.prompt('s1', 'steer me', {
        onBusy: 'steer',
        clientRequestId: 'c1',
        context: [{ sessionId: 's1' }],
        recall: { maxTokens: 10 },
      });
      const steer = h.calls.sessionSteer[0] as { opts?: Record<string, unknown> } | undefined;
      ok =
        (result as unknown as { id?: string }).id === 't1' &&
        steer?.opts?.['clientRequestId'] === 'c1' &&
        JSON.stringify(steer?.opts?.['context']) === JSON.stringify([{ sessionId: 's1' }]) &&
        h.calls.starts.length === 0;
    } else if (scenario === 'prompt_invalid_text') {
      const emptyRejected = await expectCode(() => h.methods.prompt('s1', '   '), 'INVALID_STATE');
      const nulRejected = await expectCode(() => h.methods.prompt('s1', 'a\0b'), 'INVALID_STATE');
      ok = emptyRejected && nulRejected && h.calls.starts.length === 0;
    } else if (scenario === 'prompt_blocked') {
      const blockedRejected = await expectCode(() => h.methods.prompt('s1', 'hello'), 'INVALID_STATE');
      h.setRunning(false);
      const allowed = await h.methods.prompt('s1', 'hello');
      ok =
        blockedRejected && h.calls.starts.length === 1 && (allowed as unknown as { id?: string }).id === 't1';
    } else if (scenario === 'prompt_model_error') {
      const rejected = await expectCode(
        () => h.methods.prompt('s1', 'hello', { model: 'bad' }),
        'MODEL_UNKNOWN',
      );
      ok = rejected && h.calls.starts.length === 0;
    } else if (scenario === 'settings') {
      const listed = await h.methods.models('a1', { refresh: true });
      const updatedModel = await h.methods.setModel('s1', 'm2');
      const invalidated =
        h.session.availableEfforts === undefined &&
        (h.session as unknown as Record<string, unknown>)['activeEffort'] === undefined;
      const updatedMode = await h.methods.setMode('s1', 'auto');
      const updatedEffort = await h.methods.setEffort('s1', 'high');
      const thought = (h.session.configOptions as Array<{ id?: string; current?: string }>)[0];
      const modelInput = h.calls.settings[0];
      const modeInput = h.calls.settings[1];
      const effortInput = h.calls.settings[2];
      ok =
        (listed as Array<{ id?: string }>)[0]?.id === 'm1' &&
        h.calls.modelLists[0]?.[1] === true &&
        updatedModel === h.session &&
        updatedMode === h.session &&
        updatedEffort === h.session &&
        invalidated &&
        h.calls.seeds.includes('s1') &&
        thought?.current === 'high' &&
        modelInput?.['field'] === 'model' &&
        modelInput?.['reportedField'] === 'activeModel' &&
        JSON.stringify(modelInput?.['clearUsageFields']) === JSON.stringify(['contextWindow']) &&
        modeInput?.['reportedField'] === 'modeCurrent' &&
        (modeInput?.['gate'] as { flag?: string } | undefined)?.flag === 'modes' &&
        effortInput?.['reportedField'] === 'activeEffort' &&
        h.calls.publish.some((e) => e['type'] === 'session.model' && e['model'] === 'm2') &&
        h.calls.publish.some((e) => e['type'] === 'session.mode' && e['permissionMode'] === 'auto') &&
        h.calls.publish.some((e) => e['type'] === 'session.effort' && e['effort'] === 'high');
    } else if (scenario === 'fork_missing_native') {
      const rejected = await expectCode(async () => h.methods.fork('s1'), 'INVALID_STATE');
      ok = rejected && h.calls.creates.length === 0;
    } else if (scenario === 'fork_ok') {
      const child = h.methods.fork('s1', { title: 'Child' });
      const init = h.calls.creates[0];
      ok =
        (child as unknown as { id?: string }).id === 's2' &&
        (child as unknown as { forkFrom?: string }).forkFrom === 'n1' &&
        init?.['adapterId'] === 'a1' &&
        init?.['cwd'] === '/work' &&
        init?.['parentSessionId'] === 's1' &&
        init?.['title'] === 'Child' &&
        init?.['model'] === 'pmodel' &&
        init?.['permissionMode'] === 'ask' &&
        init?.['effort'] === 'high' &&
        Array.isArray(init?.['mcpServers']) &&
        h.calls.requires.includes('s1') &&
        h.events.length === 0;
    } else if (scenario === 'resume_latest') {
      const resumed = await h.methods.resumeLatest({ adapterId: 'a2' });
      const noneRejected = await expectCode(
        () => h.methods.resumeLatest({ adapterId: 'none' }),
        'SESSION_NOT_FOUND',
      );
      ok = (resumed as unknown as { id?: string }).id === 's2' && h.calls.resumes[0] === 's2' && noneRejected;
    } else if (scenario === 'interrupt') {
      await h.methods.interrupt('s1');
      ok =
        h.calls.abort.length === 1 &&
        h.calls.abort[0]?.[0] === 's1' &&
        h.calls.abort[0]?.[1] === 'interrupted by consumer' &&
        h.calls.requires[0] === 's1';
    } else if (scenario === 'steer_handle') {
      await h.methods.steer('s1', 'hello', {
        clientRequestId: 'c1',
        referencedContext: 'ref',
      });
      const steerEvent = h.calls.publish[0];
      const recallEvent = h.calls.publish[1];
      ok =
        h.calls.handleSteer[0] === 'ctx\n\nref\n\nhello' &&
        h.calls.adapterSteer.length === 0 &&
        h.calls.publish.length === 2 &&
        steerEvent?.['type'] === 'steer.sent' &&
        recallEvent?.['type'] === 'recall.applied' &&
        steerEvent?.['sessionId'] === 's1' &&
        steerEvent?.['turnId'] === 't1' &&
        steerEvent?.['text'] === 'hello' &&
        steerEvent?.['clientRequestId'] === 'c1' &&
        recallEvent?.['sessionId'] === 's1' &&
        recallEvent?.['turnId'] === 't1' &&
        h.calls.touches.includes('s1');
    } else if (scenario === 'steer_adapter_failopen') {
      await h.methods.steer('s1', 'hello', { referencedContext: 'ref' });
      ok =
        h.calls.adapterSteer[0]?.[0] === 's1' &&
        h.calls.adapterSteer[0]?.[1] === 'ref\n\nhello' &&
        h.calls.publish.length === 1 &&
        h.calls.publish[0]?.['type'] === 'steer.sent' &&
        h.calls.touches.includes('s1');
    } else if (scenario === 'prompt_skill_preload') {
      const result = await h.methods.prompt('s1', 'hello', { referencedContext: 'ref' });
      const start = h.calls.starts[0] as {
        text?: string;
        recallCallback?: { beforeRun?: (signal?: AbortSignal) => Promise<Record<string, unknown>> };
      };
      const before = await start?.recallCallback?.beforeRun?.(undefined);
      const skillCall = h.calls.skillCalls[0];
      ok =
        (result as unknown as { id?: string }).id === 't1' &&
        start?.text === 'hello' &&
        before?.['outboundText'] === 'skill\n\nrecalled\n\nref\n\nhello' &&
        skillCall?.['phase'] === 'prompt' &&
        skillCall?.['recallInjected'] === true &&
        h.calls.logWarns.length === 0 &&
        h.events.includes('run');
    } else if (scenario === 'prompt_skill_failopen') {
      const result = await h.methods.prompt('s1', 'hello', { referencedContext: 'ref' });
      const start = h.calls.starts[0] as {
        text?: string;
        recallCallback?: { beforeRun?: (signal?: AbortSignal) => Promise<Record<string, unknown>> };
      };
      const before = await start?.recallCallback?.beforeRun?.(undefined);
      const skillCall = h.calls.skillCalls[0];
      ok =
        (result as unknown as { id?: string }).id === 't1' &&
        start?.text === 'hello' &&
        before?.['outboundText'] === 'recalled\n\nref\n\nhello' &&
        skillCall?.['phase'] === 'prompt' &&
        skillCall?.['recallInjected'] === true &&
        h.calls.logWarns.includes('skill preload failed before prompt') &&
        h.calls.starts.length === 1 &&
        h.events.includes('run');
    } else if (scenario === 'steer_skill_preload') {
      await h.methods.steer('s1', 'hello', { referencedContext: 'ref' });
      const skillCall = h.calls.skillCalls[0];
      ok =
        h.calls.handleSteer[0] === 'skill\n\nctx\n\nref\n\nhello' &&
        h.calls.adapterSteer.length === 0 &&
        skillCall?.['phase'] === 'steer' &&
        skillCall?.['recallInjected'] === true &&
        h.calls.logWarns.length === 0 &&
        h.calls.publish.length === 1 &&
        h.calls.publish[0]?.['type'] === 'steer.sent' &&
        h.calls.touches.includes('s1');
    } else if (scenario === 'steer_skill_failopen') {
      await h.methods.steer('s1', 'hello', { referencedContext: 'ref' });
      const skillCall = h.calls.skillCalls[0];
      ok =
        h.calls.handleSteer[0] === 'ctx\n\nref\n\nhello' &&
        h.calls.adapterSteer.length === 0 &&
        skillCall?.['phase'] === 'steer' &&
        skillCall?.['recallInjected'] === true &&
        h.calls.logWarns.includes('skill preload failed before steer') &&
        h.calls.publish.length === 1 &&
        h.calls.publish[0]?.['type'] === 'steer.sent' &&
        h.calls.touches.includes('s1');
    } else {
      h.setLive(undefined);
      const noLive = await expectCode(() => h.methods.steer('s1', 'hi'), 'INVALID_STATE');
      h.setLive({ id: 't1' } as Turn);
      const empty = await expectCode(() => h.methods.steer('s1', '  '), 'INVALID_STATE');
      const nul = await expectCode(() => h.methods.steer('s1', 'a\0b'), 'INVALID_STATE');
      const unsupported = await expectCode(() => h.methods.steer('s1', 'ok'), 'INVALID_STATE');
      ok = noLive && empty && nul && unsupported && h.calls.publish.length === 0;
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
};

export const turnMethodsContractHolds = () => outcome !== 'fail';
