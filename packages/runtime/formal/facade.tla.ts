/**
 * DIRECT — exercises `packages/runtime/src/facade.ts` (`createFacade`) adapter
 * management, quota caching, login, session/attention/policy/event delegation,
 * and ordered runtime shutdown with fake parts.
 *
 * State: scenario preset and pass/fail result.
 * Bounds: 13 scenarios covering adapter list/get/refresh/register/unregister,
 * quota cache/error, login, delegations, and close ordering.
 * Properties: active-session guards reject register/unregister unless allowed;
 * adapter refresh/register/unregister detach, invalidate models, publish the
 * matching runtime event, and preserve inferred source; quota caches within the
 * 30s window and drops failed/invalidated entries; missing login flow raises
 * INVALID_STATE while successful login probes and publishes; attention answers
 * are tagged consumer; policy rules are inline; close disposes/expires/closes
 * bus/store in order.
 * Exclusions: concrete adapter/process I/O, bus/store/router implementations,
 * registry internals (`registry.tla.ts`), exact error wording.
 * @covers packages/runtime/src/facade.ts
 */
import type { AgentAdapter, AttentionOutcome, PolicyIntent, Session } from '@dirijen/protocol';
import { createFacade } from '../src/facade.ts';

type FacadeScenario =
  | 'adapters_list_get'
  | 'refresh'
  | 'register_reject_active'
  | 'register_ok'
  | 'unregister_missing'
  | 'unregister_reject_active'
  | 'unregister_force'
  | 'quota_none'
  | 'quota_cache'
  | 'quota_error'
  | 'login_missing'
  | 'login_ok'
  | 'delegations_close';

let scenario: FacadeScenario = 'adapters_list_get';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseFacadeScenario = (next: FacadeScenario) => {
  scenario = next;
  outcome = 'idle';
};

interface FakeCallLog {
  readonly events: string[];
}

const makeFacade = (log: FakeCallLog) => {
  let now = 0;
  let quotaReads = 0;
  let quotaFails = scenario === 'quota_error';
  const adapter: Record<string, unknown> = {
    id: 'a1',
    name: 'Adapter One',
    tier: 'T1',
    probe: async () => {
      log.events.push('probe');
      return { installed: true, binary: 'a', version: '1', auth: { state: 'ok' } };
    },
    capabilities: {
      modes: true,
      effort: true,
      fork: true,
      compact: true,
      shell: true,
      stopTask: true,
      rollback: true,
      structuredOutput: false,
      images: false,
    },
    session: { importable: true, history: true },
    attention: { structured: true },
    onNoAnswer: 'deny',
    ...(scenario === 'quota_none'
      ? {}
      : {
          quota: async () => {
            quotaReads += 1;
            log.events.push('quota');
            if (quotaFails) throw new Error('quota failed');
            return [{ status: 'allowed' }];
          },
        }),
    ...(scenario === 'login_missing'
      ? {}
      : {
          login: async () => {
            log.events.push('login');
            return { ok: true };
          },
        }),
  };
  if (scenario === 'login_ok' && (adapter as Record<string, unknown>)['login'] !== undefined) {
    (adapter as unknown as { login: () => Promise<{ ok: boolean }> }).login = async () => {
      log.events.push('login');
      return { ok: true };
    };
  }

  const active: Session[] = [{ id: 's1', adapterId: 'a1', state: 'working', cwd: '/work' } as Session];
  let registryHas = true;
  let source = 'workspace';
  const sessions = {
    detachAdapter: async (id: string, opts?: { force?: boolean }) => {
      log.events.push(`detach:${id}:${opts?.force === true}`);
    },
    invalidateModels: (id: string) => {
      log.events.push(`invalidateModels:${id}`);
    },
    list: (filter?: { adapterId?: string; state?: string[] }) => {
      if (filter?.adapterId !== 'a1') return [];
      if (scenario === 'register_ok' || scenario === 'unregister_missing') return [];
      if (scenario === 'refresh' || scenario === 'login_ok') return [];
      return active;
    },
    models: async () => [{ id: 'm1' }],
    adapterCommands: async () => [{ name: 'cmd' }],
    adapterMcpServers: async () => [],
    inspectIntegrations: async () => [],
    installIntegration: async () => ({ id: 'i1', kind: 'mcp', installed: true, supported: true }),
    listNative: async () => [],
    create: async () => ({ id: 's1' }),
    get: async (id: string) => ({ id }),
    prompt: async () => ({ id: 't1' }),
    setModel: async () => ({ id: 's1' }),
    setMode: async () => ({ id: 's1' }),
    setEffort: async () => ({ id: 's1' }),
    commands: async () => [],
    fork: async () => ({ id: 's2' }),
    resumeLatest: async () => ({ id: 's1' }),
    interrupt: async () => {},
    steer: async () => {},
    compact: async () => ({ status: 'completed' }),
    rollback: async () => {},
    nativeHistory: async () => ({ messages: [] }),
    importNative: () => ({ id: 's1' }),
    setConfig: async () => ({ id: 's1' }),
    shell: async () => {},
    stopTask: async () => {},
    mcpServers: async () => [],
    prepare: async () => ({ id: 's1' }),
    delete: async () => {},
    resume: async () => ({ id: 's1' }),
    close: async () => {},
    messages: () => [],
    search: async () => [],
    recall: async () => ({ sessionId: 's1', markdown: '' }),
    view: async () => ({ sessionId: 's1' }),
    resolvePointer: async () => ({}),
    recallPreview: async () => ({ query: '', candidates: [], totalTokens: 0 }),
    recallStats: () => ({ sessions: 1, chunks: 0 }),
    rebuildRecallIndex: () => ({ sessions: 1, chunks: 0 }),
    snapshot: () => ({ messages: [], headSeq: 0 }),
    dispose: async () => {
      log.events.push('dispose');
    },
  };
  const registry = {
    infos: () => [{ id: 'a1', name: 'Adapter One' }],
    get: (id: string) => {
      if (id !== 'a1') throw Object.assign(new Error('missing adapter'), { code: 'ADAPTER_NOT_FOUND' });
      return adapter;
    },
    sourceOf: () => source,
    has: (id: string) => id === 'a1' && registryHas,
    register: (registered: unknown, nextSource: string) => {
      registryHas = true;
      source = nextSource;
      log.events.push(`register:${(registered as { id: string }).id}:${nextSource}`);
    },
    unregister: (id: string) => {
      registryHas = false;
      log.events.push(`unregister:${id}`);
    },
  };
  const bus = {
    publishRuntime: (event: { type?: string }) => {
      log.events.push(`publish:${event.type}`);
    },
    subscribe: (filter?: unknown) => {
      log.events.push(`subscribe:${JSON.stringify(filter)}`);
      return 'subscription';
    },
    history: async (filter?: unknown) => {
      log.events.push(`history:${JSON.stringify(filter)}`);
      return [{ seq: 1 }];
    },
    agentHistory: async (filter?: unknown) => {
      log.events.push(`agentHistory:${JSON.stringify(filter)}`);
      return [{ seq: 1 }];
    },
    lastSeqFor: (id: string | null) => {
      log.events.push(`lastSeqFor:${id}`);
      return 7;
    },
    close: () => {
      log.events.push('bus.close');
    },
  };
  const router = {
    list: (filter?: unknown) => {
      log.events.push(`router.list:${JSON.stringify(filter)}`);
      return [{ id: 'r1' }];
    },
    answer: async (
      id: string,
      requestId: string,
      generation: number,
      answer: AttentionOutcome,
      by: string,
    ) => {
      log.events.push(`answer:${id}:${requestId}:${generation}:${answer.type}:${by}`);
      return { accepted: true };
    },
    expireAllPending: (reason: string) => {
      log.events.push(`expireAll:${reason}`);
    },
  };
  const policy = {
    add: (rules: unknown, source: string) => {
      log.events.push(`policy.add:${source}:${JSON.stringify(rules)}`);
    },
    explain: (intent: PolicyIntent) => {
      log.events.push(`policy.explain:${JSON.stringify(intent)}`);
      return { action: 'deny' };
    },
  };
  const store = {
    close: async () => {
      log.events.push('store.close');
    },
  };
  const ctx = {
    clock: { now: () => now },
    log: { warn: () => log.events.push('warn') },
  };
  const facade = createFacade({
    ctx: ctx as never,
    store: store as never,
    bus: bus as never,
    router: router as never,
    registry: registry as never,
    policy: policy as never,
    sessions: sessions as never,
    env: { K: 'V' },
  });
  return {
    facade,
    getQuotaReads: () => quotaReads,
    setQuotaFail: (fail: boolean) => {
      quotaFails = fail;
    },
    advanceClock: () => {
      now += 31_000;
    },
  };
};

export const runFacadeScenario = async () => {
  const log = { events: [] as string[] };
  const h = makeFacade(log);
  let ok = true;
  try {
    if (scenario === 'adapters_list_get') {
      const list = await h.facade.adapters.list();
      const info = await h.facade.adapters.get('a1');
      ok = list.length === 1 && (info as { id?: string }).id === 'a1' && log.events.includes('probe');
    } else if (scenario === 'refresh') {
      const info = await h.facade.adapters.refresh('a1');
      ok =
        (info as { id?: string }).id === 'a1' &&
        log.events.includes('detach:a1:false') &&
        log.events.includes('invalidateModels:a1') &&
        log.events.includes('probe') &&
        log.events.includes('publish:adapter.probed');
    } else if (scenario === 'register_reject_active') {
      try {
        await h.facade.adapters.register({ id: 'a1' } as AgentAdapter, { replaceActive: false });
        ok = false;
      } catch (error) {
        ok =
          (error as { code?: string }).code === 'INVALID_STATE' &&
          !log.events.some((e) => e.startsWith('register:'));
      }
    } else if (scenario === 'register_ok') {
      await h.facade.adapters.register({ id: 'a2' } as AgentAdapter);
      ok =
        log.events.includes('detach:a2:false') &&
        log.events.includes('invalidateModels:a2') &&
        log.events.includes('register:a2:user') &&
        log.events.includes('publish:adapter.registered');
    } else if (scenario === 'unregister_missing') {
      const result = await h.facade.adapters.unregister('missing');
      ok = result === false && log.events.length === 0;
    } else if (scenario === 'unregister_reject_active') {
      try {
        await h.facade.adapters.unregister('a1');
        ok = false;
      } catch (error) {
        ok = (error as { code?: string }).code === 'INVALID_STATE' && !log.events.includes('unregister:a1');
      }
    } else if (scenario === 'unregister_force') {
      const result = await h.facade.adapters.unregister('a1', { force: true });
      ok =
        result === true &&
        log.events.includes('detach:a1:true') &&
        log.events.includes('invalidateModels:a1') &&
        log.events.includes('unregister:a1') &&
        log.events.includes('publish:adapter.unregistered');
    } else if (scenario === 'quota_none') {
      const result = await h.facade.adapters.quota('a1');
      ok = result.length === 0 && h.getQuotaReads() === 0;
    } else if (scenario === 'quota_cache') {
      const first = await h.facade.adapters.quota('a1');
      const second = await h.facade.adapters.quota('a1');
      ok = first.length === 1 && second.length === 1 && h.getQuotaReads() === 1;
    } else if (scenario === 'quota_error') {
      const first = await h.facade.adapters.quota('a1');
      const second = await h.facade.adapters.quota('a1');
      ok =
        first.length === 0 && second.length === 0 && h.getQuotaReads() === 2 && log.events.includes('warn');
    } else if (scenario === 'login_missing') {
      try {
        await h.facade.adapters.login('a1', {} as never);
        ok = false;
      } catch (error) {
        ok = (error as { code?: string }).code === 'INVALID_STATE';
      }
    } else if (scenario === 'login_ok') {
      const result = await h.facade.adapters.login('a1', {} as never);
      ok =
        result.ok === true &&
        log.events.includes('detach:a1:false') &&
        log.events.includes('invalidateModels:a1') &&
        log.events.includes('probe') &&
        log.events.includes('publish:adapter.probed');
    } else {
      const created = await h.facade.sessions.create({ adapterId: 'a1', cwd: '/work' });
      const prompt = await h.facade.sessions.prompt('s1', 'hi');
      const messages = await h.facade.sessions.messages('s1');
      const listAttention = await h.facade.attention.list({ sessionId: 's1' });
      await h.facade.attention.answer('s1', 'r1', 1, { type: 'approved' });
      h.facade.policy.add([{ match: { tool: 'bash' }, action: 'allow_once' }]);
      await h.facade.policy.explain({ sessionId: 's1', tool: 'bash' });
      const subscription = h.facade.events.subscribe({ sessionId: 's1' });
      const history = await h.facade.events.history({ sessionId: 's1' });
      const agentHistory = await h.facade.events.agentHistory({});
      const lastSeq = await h.facade.events.lastSeq();
      await h.facade.close();
      ok =
        (created as { id?: string }).id === 's1' &&
        (prompt as { id?: string }).id === 't1' &&
        Array.isArray(messages) &&
        Array.isArray(listAttention) &&
        String(subscription) === 'subscription' &&
        Array.isArray(history) &&
        Array.isArray(agentHistory) &&
        lastSeq === 7 &&
        log.events.some((entry) => entry.startsWith('policy.add:inline')) &&
        log.events.includes('answer:s1:r1:1:approved:consumer') &&
        log.events.indexOf('dispose') < log.events.indexOf('expireAll:runtime closing') &&
        log.events.indexOf('expireAll:runtime closing') < log.events.indexOf('bus.close') &&
        log.events.indexOf('bus.close') < log.events.indexOf('store.close');
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
};

export const facadeContractHolds = () => outcome !== 'fail';
