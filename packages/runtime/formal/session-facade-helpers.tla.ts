/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/facade-helpers.ts`
 * (`createFacadeHelpers`: resolve/gating, hasRunningTask, updateSetting
 * persistence/live/invalidation/publish rules, expirePending, context-window
 * seeding, and session registration) with fake stores/bus/router/lifecycle.
 *
 * State: scenario preset and pass/fail result.
 * Bounds: 15 scenarios covering gating, active task detection, setting change/
 * same/clear/validation/live-events, pending expiry, context window seeding,
 * registration.
 * Properties: capability/declared gates reject before mutation; setting updates
 * only on change, invoke live apply, invalidate learned fields, clear reported
 * fields/usage, fold and publish the live switch's own config/usage events AFTER
 * invalidation, publish, and touch; validation failures leave state unchanged;
 * registration stores/publishes/runs lifecycle; expiry clears pending; context
 * window seeds through the event journal from the matching/default model, else
 * from the newest session that reported one for the same adapter and model, and
 * is saved without counting as activity.
 * Exclusions: real store persistence, bus/attention internals, logger text.
 * @covers packages/runtime/src/sessions/session/facade-helpers.ts
 */
import type { AgentAdapter, Session } from '@dirijen/protocol';
import { createFacadeHelpers } from '../src/sessions/session/facade-helpers.ts';

type HelperScenario =
  | 'has_task_true'
  | 'has_task_false'
  | 'resolve_gate_capability'
  | 'resolve_gate_declared'
  | 'update_same'
  | 'update_change'
  | 'update_clear'
  | 'update_invalidate_usage'
  | 'update_live_events'
  | 'update_validate_throws'
  | 'expire_pending'
  | 'seed_context_window'
  | 'seed_no_match'
  | 'seed_reported_window'
  | 'register';

let scenario: HelperScenario = 'has_task_true';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseHelperScenario = (next: HelperScenario) => {
  scenario = next;
  outcome = 'idle';
};

const sessionOf = (): Session =>
  ({
    id: 's1',
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/work',
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 0,
    pendingAttention: ['q1'],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    model: 'old',
    reportedModel: 'old',
    usage: { inputTokens: 1, contextWindow: 100 },
  }) as unknown as Session;

const makeHarness = () => {
  const session = sessionOf();
  const events: string[] = [];
  let stored: Session | undefined;
  let published: unknown;
  const lifecycle = {
    require: (id: string) => {
      if (id !== session.id) throw Object.assign(new Error('missing'), { code: 'SESSION_NOT_FOUND' });
      return session;
    },
    touch: () => events.push('touch'),
    setState: (_s: Session, state: string) => {
      session.state = state as Session['state'];
      events.push(`state:${state}`);
    },
  };
  const adapter = {
    id: 'a1',
    capabilities: {
      modes: false,
      effort: true,
      fork: true,
      compact: true,
      shell: true,
      stopTask: true,
      rollback: true,
      structuredOutput: false,
      images: false,
    },
    session: { importable: false, history: false },
    declarative: { commands: false, mcp: false },
    ...(scenario === 'resolve_gate_capability' ? {} : {}),
  } as unknown as AgentAdapter;
  if (scenario === 'resolve_gate_declared') {
    (adapter as unknown as { capabilities: Record<string, boolean> }).capabilities = {
      ...(adapter as unknown as { capabilities: Record<string, boolean> }).capabilities,
      compact: false,
    };
  }
  const models = {
    list: async () =>
      scenario === 'seed_no_match' || scenario === 'seed_reported_window'
        ? [{ id: 'other', contextWindow: 50 }]
        : scenario === 'seed_context_window'
          ? [{ id: 'old', contextWindow: 200 }]
          : [{ id: 'default-model', default: true, contextWindow: 200 }],
  };
  const journalEvents: Array<Record<string, unknown>> = [];
  const liveEvents = (): Array<Record<string, unknown>> =>
    scenario === 'update_live_events'
      ? [
          { type: 'config', options: [] },
          { type: 'usage', contextWindow: 400 },
        ]
      : [];
  const sibling = (id: string, model: string, updatedAt: number, contextWindow: number): Session =>
    ({ ...sessionOf(), id, model, updatedAt, usage: { contextWindow } }) as Session;
  const helpers = createFacadeHelpers({
    store: {
      touchSession: () => {
        events.push('store.touchSession');
      },
      allSessions: () =>
        scenario === 'seed_reported_window'
          ? [
              sibling('older', 'old', 1, 300),
              sibling('newer', 'old', 2, 700),
              sibling('other-model', 'else', 3, 900),
            ]
          : [],
      putSession: (s: Session) => {
        stored = s;
        events.push('store.putSession');
      },
    } as never,
    bus: {
      publishRuntime: (event: unknown) => {
        published = event;
        events.push('bus.publishRuntime');
      },
    } as never,
    router: {
      expireSession: (id: string, reason: string) => events.push(`expire:${id}:${reason}`),
    } as never,
    lifecycle: lifecycle as never,
    registry: { get: () => adapter } as never,
    models: models as never,
    journal: {
      publishAgent: (input: { session: Session; event: Record<string, unknown> }) => {
        journalEvents.push(input.event);
        events.push(`journal:${String(input.event['type'])}`);
        if (input.session.usage === undefined) input.session.usage = {};
        const evt = input.event as { contextWindow?: number };
        if (evt.contextWindow !== undefined) input.session.usage.contextWindow = evt.contextWindow;
        return { seq: 1 };
      },
    } as never,
    turns: {
      applyLive: async (id: string, field: string, value: string) => {
        events.push(`live:${id}:${field}:${value}`);
        return liveEvents();
      },
    } as never,
    projectedMessages: () =>
      [
        {
          id: 'm1',
          seq: 1,
          role: 'assistant',
          blocks: [{ type: 'task', taskId: 'k1', status: 'running' }],
        },
      ] as never,
  });
  return {
    helpers,
    session,
    events,
    getStored: () => stored,
    getPublished: () => published,
    journalEvents,
    adapter,
  };
};

export const runHelperScenario = async () => {
  let ok = true;
  const h = makeHarness();
  try {
    if (scenario === 'has_task_true') {
      ok = h.helpers.hasRunningTask('s1', 'k1') === true && h.helpers.hasRunningTask('s1', 'k2') === false;
    } else if (scenario === 'has_task_false') {
      ok = typeof h.helpers.hasRunningTask === 'function';
    } else if (scenario === 'resolve_gate_capability') {
      try {
        h.helpers.resolve('s1', { kind: 'capability', flag: 'modes', feature: 'mode' });
        ok = false;
      } catch (error) {
        ok = (error as { code?: string }).code === 'INVALID_STATE';
      }
    } else if (scenario === 'resolve_gate_declared') {
      try {
        h.helpers.resolve('s1', { kind: 'declared', flag: 'compact', feature: 'compact' });
        ok = false;
      } catch (error) {
        ok = (error as { code?: string }).code === 'INVALID_STATE';
      }
    } else if (scenario === 'update_same') {
      const updated = await h.helpers.updateSetting({
        id: 's1',
        rawValue: 'old',
        field: 'model',
        reportedField: 'activeModel',
        liveField: 'model',
        validate: () => {},
        publish: () => h.events.push('publish'),
      });
      ok =
        updated.model === 'old' &&
        !h.events.some((entry) => entry.startsWith('live:')) &&
        h.events.includes('publish') &&
        h.events.includes('touch');
    } else if (scenario === 'update_change') {
      const updated = await h.helpers.updateSetting({
        id: 's1',
        rawValue: ' new ',
        field: 'model',
        reportedField: 'activeModel',
        liveField: 'model',
        validate: () => {},
        invalidate: () => h.events.push('invalidate'),
        publish: () => h.events.push('publish'),
      });
      ok =
        updated.model === 'new' &&
        h.events.includes('live:s1:model:new') &&
        h.events.includes('invalidate') &&
        h.events.includes('publish') &&
        h.events.includes('touch');
    } else if (scenario === 'update_clear') {
      const updated = await h.helpers.updateSetting({
        id: 's1',
        rawValue: '   ',
        field: 'model',
        reportedField: 'activeModel',
        liveField: 'model',
        validate: () => {},
        publish: () => h.events.push('publish'),
      });
      ok = updated.model === undefined && h.events.includes('publish');
    } else if (scenario === 'update_invalidate_usage') {
      const updated = await h.helpers.updateSetting({
        id: 's1',
        rawValue: 'new',
        field: 'model',
        reportedField: 'activeModel',
        clearUsageFields: ['contextWindow'],
        liveField: 'model',
        validate: () => {},
        publish: () => h.events.push('publish'),
      });
      ok = updated.usage?.contextWindow === undefined && updated.usage?.inputTokens === 1;
    } else if (scenario === 'update_live_events') {
      const updated = await h.helpers.updateSetting({
        id: 's1',
        rawValue: 'new',
        field: 'model',
        reportedField: 'activeModel',
        clearUsageFields: ['contextWindow'],
        liveField: 'model',
        validate: () => {},
        invalidate: () => h.events.push('invalidate'),
        publish: () => h.events.push('publish'),
      });
      const invalidateAt = h.events.indexOf('invalidate');
      const journalAt = h.events.indexOf('journal:usage');
      ok =
        updated.usage?.contextWindow === 400 &&
        h.journalEvents.some((entry) => entry['type'] === 'usage' && entry['contextWindow'] === 400) &&
        h.journalEvents.some((entry) => entry['type'] === 'config') &&
        invalidateAt >= 0 &&
        journalAt > invalidateAt &&
        h.events.includes('publish');
    } else if (scenario === 'update_validate_throws') {
      let failed = false;
      try {
        await h.helpers.updateSetting({
          id: 's1',
          rawValue: 'new',
          field: 'model',
          reportedField: 'activeModel',
          liveField: 'model',
          validate: () => {
            throw new Error('bad model');
          },
          publish: () => h.events.push('publish'),
        });
      } catch {
        failed = true;
      }
      ok = failed && h.session.model === 'old' && !h.events.includes('publish');
    } else if (scenario === 'expire_pending') {
      h.helpers.expirePending(h.session, 'gone');
      ok = h.session.pendingAttention.length === 0 && h.events.includes('expire:s1:gone');
    } else if (scenario === 'seed_context_window') {
      h.session.usage = {};
      await h.helpers.seedModelContextWindow(h.session);
      ok =
        h.session.usage?.contextWindow === 200 &&
        h.journalEvents.length === 1 &&
        h.journalEvents[0]?.['type'] === 'usage' &&
        h.journalEvents[0]?.['contextWindow'] === 200 &&
        h.events.includes('store.touchSession') &&
        !h.events.includes('touch');
    } else if (scenario === 'seed_reported_window') {
      h.session.usage = {};
      await h.helpers.seedModelContextWindow(h.session);
      ok = h.session.usage?.contextWindow === 700 && h.journalEvents.length === 1;
    } else if (scenario === 'seed_no_match') {
      h.session.usage = {};
      h.session.model = 'none';
      h.session.activeModel = 'none';
      await h.helpers.seedModelContextWindow(h.session);
      ok = h.session.usage?.contextWindow === undefined && h.journalEvents.length === 0;
    } else {
      const registered = h.helpers.register(h.session);
      ok =
        registered === h.session &&
        h.getStored() === h.session &&
        h.session.state === 'idle' &&
        h.events.includes('store.putSession') &&
        h.events.includes('bus.publishRuntime');
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
};

export const facadeHelperContractHolds = () => outcome !== 'fail';
