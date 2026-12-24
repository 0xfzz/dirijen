/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/models.ts`
 * (`createModelCatalog`: `list`, `learn`, `assertKnown`, `invalidate`).
 *
 * State: `lastCase` selects one of 9 catalog scenarios; `caseHolds` records
 * the evaluated result of the action that drives the production catalog.
 * Bounds: fixed adapter ids and two-model lists; fresh catalog per scenario.
 * Properties: learned models seed adapters without a list command; a listing
 * failure falls back to learned models; learned models never overwrite a
 * listed cache; `refresh` re-queries the adapter and replaces the cache;
 * empty/unknown lists stay permissive in `assertKnown`; unknown models raise
 * `MODEL_UNKNOWN`; `invalidate` drops both cached and learned state.
 * Exclusions: registry hot-replace/unregister, real adapters/process I/O,
 * logger message formatting, concurrent catalog calls.
 */
import type { AdapterCtx, AgentAdapter, Model } from '@dirijen/protocol';
import { ModelError } from '@dirijen/protocol';
import type { Registry } from '../src/registry.ts';
import { createModelCatalog } from '../src/sessions/session/models.ts';

type CaseId =
  | 'learned_fallback'
  | 'list_failure_fallback'
  | 'listed_cache_not_overwritten'
  | 'refresh_replaces'
  | 'empty_list'
  | 'assert_empty_passes'
  | 'assert_known_passes'
  | 'assert_unknown_throws'
  | 'invalidate_clears';

type AdapterSpec = {
  id: string;
  name: string;
  list?: () => Promise<Model[]>;
};

const model = (id: string): Model => ({ id });

const makeAdapter = (spec: AdapterSpec): AgentAdapter =>
  ({
    id: spec.id,
    name: spec.name,
    ...(spec.list !== undefined ? { models: spec.list } : {}),
  }) as unknown as AgentAdapter;

const makeRegistry = (adapters: readonly AgentAdapter[]): Registry => {
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  return {
    get: (id: string) => {
      const adapter = byId.get(id);
      if (adapter === undefined) throw new Error(`missing adapter ${id}`);
      return adapter;
    },
  } as unknown as Registry;
};

const makeCtx = (): AdapterCtx => ({ log: { warn: () => {} } }) as unknown as AdapterCtx;

const idsOf = (models: readonly Model[]): string => models.map((item) => item.id).join(',');

const throwsModelError = async (fn: () => Promise<void>, code: string): Promise<boolean> => {
  try {
    await fn();
    return false;
  } catch (error) {
    return error instanceof ModelError && error.code === code;
  }
};

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'learned_fallback') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1' })]),
    });
    catalog.learn('a1', [model('m1')]);
    return idsOf(await catalog.list('a1')) === 'm1' && idsOf(await catalog.list('a1', true)) === 'm1';
  }
  if (id === 'list_failure_fallback') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([
        makeAdapter({
          id: 'a1',
          name: 'A1',
          list: async () => {
            throw new Error('boom');
          },
        }),
      ]),
    });
    catalog.learn('a1', [model('m2')]);
    return idsOf(await catalog.list('a1')) === 'm2';
  }
  if (id === 'listed_cache_not_overwritten') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1', list: async () => [model('m1')] })]),
    });
    const first = idsOf(await catalog.list('a1'));
    catalog.learn('a1', [model('m2')]);
    const cached = idsOf(await catalog.list('a1'));
    const refreshed = idsOf(await catalog.list('a1', true));
    return first === 'm1' && cached === 'm1' && refreshed === 'm1';
  }
  if (id === 'refresh_replaces') {
    let response = [model('m1')];
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1', list: async () => response })]),
    });
    const first = idsOf(await catalog.list('a1'));
    response = [model('m2')];
    const stale = idsOf(await catalog.list('a1'));
    const refreshed = idsOf(await catalog.list('a1', true));
    return first === 'm1' && stale === 'm1' && refreshed === 'm2';
  }
  if (id === 'empty_list') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1', list: async () => [] })]),
    });
    return idsOf(await catalog.list('a1')) === '';
  }
  if (id === 'assert_empty_passes') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1' })]),
    });
    await catalog.assertKnown('a1', 'anything');
    return true;
  }
  if (id === 'assert_known_passes') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1', list: async () => [model('m1')] })]),
    });
    await catalog.assertKnown('a1', 'm1');
    return true;
  }
  if (id === 'assert_unknown_throws') {
    const catalog = createModelCatalog({
      ctx: makeCtx(),
      registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1', list: async () => [model('m1')] })]),
    });
    return throwsModelError(() => catalog.assertKnown('a1', 'm2'), 'MODEL_UNKNOWN');
  }
  const catalog = createModelCatalog({
    ctx: makeCtx(),
    registry: makeRegistry([makeAdapter({ id: 'a1', name: 'A1' })]),
  });
  catalog.learn('a1', [model('m1')]);
  const before = idsOf(await catalog.list('a1'));
  catalog.invalidate('a1');
  return before === 'm1' && idsOf(await catalog.list('a1')) === '';
};

export const checkModelCatalogCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const modelCatalogCasesHold = () => lastCase === 'none' || caseHolds;
