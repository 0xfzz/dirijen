/**
 * DIRECT — exercises recall candidate gathering in
 * `packages/runtime/src/recall/gather.ts` (`createGather`) through fake view,
 * compile, compaction-detection, search, provider, and ranker ports.
 *
 * State: scenario preset and pass/fail result. Scenarios cover empty results,
 * explicit references (brief/adaptive-budget/duplicates/max cap), compaction
 * recovery, auto-search filters + dedupe, provider/ranker fail-open, abort
 * cancellation, policy clock injection, and custom redactor injection.
 * Bounds: 12 scenarios.
 * Properties: explicit references are included first and force-included;
 * duplicate ids are ignored; token budgets cap views; compaction recovery adds
 * one reference; auto-search excludes/config/scope filters drop candidates and
 * collapses duplicate cwd+title; provider/ranker failures fail open; aborted
 * signals abort with AbortError; maxSessions suppresses auto-search; policy
 * `now` reaches the store search query and drives deterministic recency;
 * an injected redactor redacts reference markdown.
 * Exclusions: exact scoring heuristics beyond exercised cases, real transcript
 * compilation (injected `compileFor`/provided minimal compiled fixture), UI.
 * @covers packages/runtime/src/recall/gather.ts
 */
import type {
  Message,
  Session,
  SessionSearchQuery,
  SessionView,
  SessionViewOptions,
} from '@dirijen/protocol';
import { createGather } from '../src/recall/gather.ts';
import { createRedactor, REDACTED } from '../src/redact.ts';
import { compileTranscript, invalidateCompiledViews } from '../src/views/compiler.ts';

type GatherScenario =
  | 'empty'
  | 'explicit_brief'
  | 'explicit_dup'
  | 'explicit_adaptive_budget'
  | 'recovery'
  | 'auto_filters'
  | 'auto_dedupe'
  | 'provider_fail'
  | 'abort'
  | 'max_explicit'
  | 'policy_now'
  | 'custom_redactor';

let scenario: GatherScenario = 'empty';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';
let lastSearchNow: number | undefined;

export const chooseGatherScenario = (next: GatherScenario) => {
  scenario = next;
  outcome = 'idle';
};

const sessionOf = (
  id: string,
  opts: {
    adapter?: string;
    cwd?: string;
    title?: string;
    nativeId?: string | null;
    adopted?: boolean;
    updatedAt?: number;
    parent?: string | null;
    forkFrom?: string | null;
  } = {},
): Session =>
  ({
    id,
    adapterId: opts.adapter ?? 'a1',
    cwd: opts.cwd ?? '/work',
    ...(opts.title !== undefined ? { title: opts.title } : {}),
    nativeId: opts.nativeId === undefined ? null : opts.nativeId,
    adopted: opts.adopted ?? false,
    updatedAt: opts.updatedAt ?? 0,
    parentSessionId: opts.parent ?? null,
    forkFrom: opts.forkFrom ?? null,
    state: 'idle',
    pendingAttention: [],
  }) as unknown as Session;

const viewOf = (sessionId: string, markdown: string, tokens: number, view: string): SessionView => ({
  sessionId,
  view: view as SessionView['view'],
  source: 'dirijen-log',
  projectionHeadSeq: 1,
  markdown,
  lines: markdown === '' ? [] : markdown.split('\n'),
  pointers: [],
  totalLines: markdown === '' ? 0 : 1,
  tokens,
  truncated: false,
  redactionCount: 0,
});

const compiledFixture = (sessionId: string) =>
  compileTranscript({
    sessionId,
    messages: [
      {
        id: 'm1',
        seq: 1,
        role: 'assistant',
        blocks: [{ type: 'text', text: 'needle body line' }],
      } as Message,
    ],
    projectionHeadSeq: 1,
    source: 'dirijen-log',
    redact: false,
  });

export const runGatherScenario = async () => {
  invalidateCompiledViews();
  let ok = true;
  const s1 = sessionOf('s1', { title: 'Current' });
  const s2 = sessionOf('s2', { adapter: 'a2', cwd: '/other', title: 'Other' });
  const s4 = sessionOf('s4', { title: 'Duplicate', cwd: '/work', updatedAt: 0 });
  const sessions = new Map<string, Session>([
    ['s1', s1],
    ['s2', s2],
    ['s3', sessionOf('s3', { adapter: 'a1', cwd: '/work', title: 'Duplicate' })],
    ['s4', s4],
  ]);
  let searchCalls = 0;
  let viewCalls = 0;
  const providers: Array<Record<string, unknown>> = [];
  const rankers: Array<Record<string, unknown>> = [];

  const deps = {
    listSessions: () => [...sessions.values()],
    getSession: (id: string) => sessions.get(id),
    searchStore: () => {
      searchCalls += 1;
      return [
        {
          sessionId: 's4',
          adapterId: 'a1',
          title: 'Needle match',
          cwd: '/work',
          updatedAt: 0,
          nativeId: null,
          score: 1,
          snippets: [{ seq: 1, role: 'assistant', excerpt: 'needle excerpt' }],
        },
      ];
    },
    projectedMessages: () => [],
    headSeq: () => 1,
    loadNative: async () => undefined,
    now: () => 0,
    providers,
    rankers,
  };

  const viewFor = async (session: Session, opts: SessionViewOptions = {}): Promise<SessionView> => {
    viewCalls += 1;
    const kind = opts.view ?? 'brief';
    if (scenario === 'explicit_adaptive_budget') {
      return viewOf(session.id, 'long adaptive body '.repeat(100), 500, kind);
    }
    if (scenario === 'custom_redactor') {
      return viewOf(session.id, 'summary hosttok_ABCDEFGH123 line', 5, kind);
    }
    return viewOf(session.id, 'summary line', 5, kind);
  };
  const compileFor = async (session: Session) => compiledFixture(session.id);
  let compaction = false;
  const detectCompaction = async () => compaction;
  const searchHit = (sessionId: string, title = 'Needle match') => ({
    sessionId,
    adapterId: 'a1',
    title,
    cwd: '/work',
    updatedAt: 0,
    nativeId: null,
    score: 1,
    snippets: [{ seq: 1, role: 'assistant', excerpt: 'needle excerpt' }],
  });
  const search = async (query: SessionSearchQuery) => {
    searchCalls += 1;
    lastSearchNow = query.now;
    if (scenario === 'auto_dedupe') return [searchHit('s3', 'Duplicate'), searchHit('s4', 'Duplicate')];
    if (scenario === 'max_explicit') return [];
    return [searchHit('s4')];
  };
  const makeGather = (depsValue: unknown, policy?: unknown) =>
    createGather({
      deps: depsValue as never,
      viewFor: viewFor as never,
      compileFor: compileFor as never,
      detectCompaction: detectCompaction as never,
      search: search as never,
      ...(policy !== undefined ? { policy: policy as never } : {}),
    });

  const signal =
    scenario === 'abort' ? ({ aborted: true, reason: undefined } as unknown as AbortSignal) : undefined;

  try {
    if (scenario === 'empty') {
      const gather = makeGather(deps);
      const result = await gather({ session: s1, query: '', config: {}, autoSearch: false });
      ok =
        result.references.length === 0 &&
        result.query === '' &&
        result.scope === 'cwd' &&
        result.totalTokens === 0;
    } else if (scenario === 'explicit_brief') {
      const gather = makeGather(deps);
      const result = await gather({
        session: s1,
        query: '',
        config: {},
        explicit: [{ sessionId: 's1', view: 'brief' }],
        autoSearch: false,
      });
      ok =
        result.references.length === 1 &&
        result.references[0]?.explicit === true &&
        result.references[0]?.reference.sessionId === 's1' &&
        result.references[0]?.reference.view === 'brief' &&
        result.references[0]?.candidate.reason === 'explicit reference' &&
        result.totalTokens === 5 &&
        result.references[0]?.markdown === 'summary line';
    } else if (scenario === 'explicit_dup') {
      const gather = makeGather(deps);
      const result = await gather({
        session: s1,
        query: '',
        config: {},
        explicit: [{ sessionId: 's1' }, { sessionId: 's1' }],
        autoSearch: false,
      });
      ok = result.references.length === 1 && viewCalls === 1;
    } else if (scenario === 'explicit_adaptive_budget') {
      const gather = makeGather(deps);
      const result = await gather({
        session: s1,
        query: 'needle',
        config: { maxTokens: 120 },
        explicit: [{ sessionId: 's1', view: 'adaptive', query: 'needle', maxTokens: 120 }],
        autoSearch: false,
      });
      ok =
        result.references.length === 1 &&
        result.references[0]?.reference.view === 'adaptive' &&
        result.references[0]?.reference.tokens <= 120 &&
        result.references[0]?.markdown.includes('needle');
    } else if (scenario === 'recovery') {
      compaction = true;
      const gather = makeGather(deps);
      const result = await gather({ session: s1, query: 'needle', config: {}, autoSearch: false });
      ok =
        result.references.length === 1 &&
        result.references[0]?.candidate.reason === 'compaction recovery' &&
        result.references[0]?.reference.sessionId === 's1';
    } else if (scenario === 'auto_filters') {
      const gather = makeGather(deps);
      const result = await gather({
        session: s1,
        query: 'needle',
        config: { include: { adapterIds: ['a1'] }, exclude: { sessionIds: ['s2'] } },
        autoSearch: true,
      });
      ok =
        result.references.length === 1 &&
        result.references[0]?.reference.sessionId === 's4' &&
        result.references[0]?.candidate.reason === 'matched 1 term' &&
        result.totalTokens === 5;
    } else if (scenario === 'auto_dedupe') {
      const gather = makeGather(deps);
      const result = await gather({ session: s1, query: 'needle', config: {}, autoSearch: true });
      ok = result.references.length === 1 && result.references[0]?.reference.sessionId === 's3';
    } else if (scenario === 'provider_fail') {
      const failDeps = {
        ...deps,
        providers: [
          {
            search: async () => {
              throw new Error('provider down');
            },
          },
        ],
        rankers: [
          {
            rank: async () => {
              throw new Error('ranker down');
            },
          },
        ],
      };
      const gather = makeGather(failDeps);
      const result = await gather({ session: s1, query: 'needle', config: {}, autoSearch: true });
      ok = result.references.length === 1 && result.references[0]?.reference.sessionId === 's4';
    } else if (scenario === 'abort') {
      const gather = makeGather(deps);
      try {
        await gather({
          session: s1,
          query: 'needle',
          config: {},
          explicit: [{ sessionId: 's1' }],
          autoSearch: false,
          ...(signal !== undefined ? { signal } : {}),
        });
        ok = false;
      } catch (error) {
        ok = (error as { name?: string }).name === 'AbortError';
      }
    } else if (scenario === 'policy_now') {
      lastSearchNow = undefined;
      const gather = makeGather(deps, { now: () => 1_000_000, defaultMinScore: 0 });
      const result = await gather({ session: s1, query: 'needle', config: {}, autoSearch: true });
      const policyNow = lastSearchNow;
      lastSearchNow = undefined;
      const gatherOverride = makeGather(deps, { now: () => 1_000_000, defaultMinScore: 0 });
      await gatherOverride({ session: s1, query: 'needle', config: {}, autoSearch: true, now: 777 });
      ok = result.references.length === 1 && policyNow === 1_000_000 && lastSearchNow === 777;
    } else if (scenario === 'custom_redactor') {
      const redactor = createRedactor([
        {
          id: 'synthetic-host-token',
          pattern: /hosttok_[A-Za-z0-9]{8,}/g,
          replace: () => REDACTED,
        },
      ]);
      const gather = makeGather({ ...deps, redactor });
      const result = await gather({
        session: s1,
        query: '',
        config: {},
        explicit: [{ sessionId: 's1' }],
        autoSearch: false,
      });
      const markdown = result.references[0]?.markdown ?? '';
      ok =
        result.references.length === 1 &&
        !markdown.includes('hosttok_ABCDEFGH123') &&
        markdown.includes(REDACTED) &&
        result.redactionCount >= 1;
    } else {
      const gather = makeGather(deps);
      const result = await gather({
        session: s1,
        query: 'needle',
        config: { maxSessions: 1 },
        explicit: [{ sessionId: 's2' }],
        autoSearch: true,
      });
      ok = result.references.length === 1 && searchCalls === 0;
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
  invalidateCompiledViews();
};

export const gatherContractHolds = () => outcome !== 'fail';
