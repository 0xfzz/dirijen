/**
 * DIRECT — exercises `packages/runtime/src/recall/rank.ts`
 * (`createRecallSearch`: keyword search enrichment/filters, regex search, and
 * native transcript on-demand search) through fake store/session/compile ports.
 *
 * State: scenario preset and pass/fail result. Cases cover keyword pointers,
 * exclusion/scope filters, minScore, regex matching/scoring, native-only
 * search, and compile failure fail-open.
 * Bounds: 9 scenarios.
 * Properties: keyword hits keep score/order, filter exclusions/scopes/minScore,
 * enrich snippets with pointers when compilation succeeds, and stay intact
 * when compilation fails; regex search scores by matched lines, respects
 * filters and limits, and redacts/limits snippets; native search only considers
 * unprojected native sessions and returns half-score hits; the policy clock
 * seeds `query.now` for store search while an explicit query.now wins.
 * Exclusions: store index internals, regex engine edge cases, real transcript
 * compilation.
 * @covers packages/runtime/src/recall/rank.ts
 */
import type { Session } from '@dirijen/protocol';
import { createRecallSearch } from '../src/recall/rank.ts';

type RankScenario =
  | 'keyword_enrich'
  | 'keyword_filter'
  | 'keyword_minscore'
  | 'keyword_minscore_tail'
  | 'regex_basic'
  | 'regex_filter'
  | 'native_search'
  | 'native_minscore'
  | 'now_policy'
  | 'compile_fail';

let scenario: RankScenario = 'keyword_enrich';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';
let lastSearchNow: number | undefined;

export const chooseRankScenario = (next: RankScenario) => {
  scenario = next;
  outcome = 'idle';
};

const sessionOf = (
  id: string,
  adapterId: string,
  cwd: string,
  title: string,
  nativeId: string | null = null,
): Session =>
  ({
    id,
    adapterId,
    cwd,
    title,
    nativeId,
    updatedAt: 0,
    adopted: false,
    parentSessionId: null,
    forkFrom: null,
    state: 'idle',
    pendingAttention: [],
  }) as unknown as Session;

const compiledOf = (sessionId: string, source = 'dirijen-log') => ({
  sessionId,
  projectionHeadSeq: 1,
  source,
  nodes: [
    {
      type: 'text',
      content: ['needle line', 'other line', 'needle second'],
      searchable: true,
      startLine: 0,
      endLine: 2,
      seq: 1,
      role: 'assistant',
    },
  ],
  lines: ['needle line', 'other line', 'needle second'],
  irLineCount: 3,
  compactSummary: false,
  redactionCount: 0,
});

const hitOf = (
  sessionId: string,
  adapterId: string,
  cwd: string,
  title: string,
  score: number,
  excerpt = 'needle excerpt',
) => ({
  sessionId,
  adapterId,
  title,
  cwd,
  updatedAt: 0,
  nativeId: null,
  score,
  snippets: [{ seq: 1, role: 'assistant', excerpt }],
});

export const runRankScenario = async () => {
  let ok = true;
  const s1 = sessionOf('s1', 'a1', '/work/sub', 'One');
  const s2 = sessionOf('s2', 'a2', '/other', 'Two');
  const s3 = sessionOf('s3', 'a1', '/work', 'Three', 'n3');
  const sessions = new Map<string, Session>([
    ['s1', s1],
    ['s2', s2],
    ['s3', s3],
  ]);
  let searchHits: ReturnType<typeof hitOf>[] = [hitOf('s1', 'a1', '/work/sub', 'One', 3)];
  let searchCalls = 0;
  let sourceSeen = '';

  const deps = {
    listSessions: () => [s1, s2, s3],
    getSession: (id: string) => sessions.get(id),
    searchStore: (query: { now?: number }) => {
      searchCalls += 1;
      lastSearchNow = query.now;
      return searchHits;
    },
    projectedMessages: () => (scenario === 'native_search' ? [] : [{ id: 'm', seq: 1 }]),
    headSeq: () => 1,
    loadNative: async () => undefined,
    now: () => 0,
    providers: [],
    rankers: [],
  } as never;

  const compileShouldThrow = scenario === 'compile_fail';
  const compileFor = async (session: Session, opts?: { source?: string }) => {
    sourceSeen = opts?.source ?? sourceSeen;
    if (compileShouldThrow) throw new Error('compile failed');
    return compiledOf(session.id, opts?.source ?? 'dirijen-log') as never;
  };

  const policySearch = createRecallSearch({ deps, compileFor, policy: { now: () => 1_000_000 } });
  const search = createRecallSearch({ deps, compileFor });

  try {
    if (scenario === 'keyword_enrich') {
      const hits = await search({ q: 'needle', limit: 5 });
      const first = hits[0];
      const snippet = first?.snippets[0];
      ok =
        first?.sessionId === 's1' &&
        snippet?.pointer?.startLine === 1 &&
        snippet?.line === 1 &&
        snippet?.blockType === 'text' &&
        snippet?.excerpt.includes('needle');
    } else if (scenario === 'keyword_filter') {
      const hits = await search({
        q: 'needle',
        limit: 5,
        excludeSessionId: 's1',
        cwd: '/work',
        scope: 'workspace',
      });
      // s1 is excluded; s2 is out of workspace scope; s3 is not in store hits.
      ok = hits.length === 0 && searchCalls === 1;
    } else if (scenario === 'keyword_minscore') {
      searchHits = [hitOf('s1', 'a1', '/work/sub', 'One', 0.1), hitOf('s2', 'a2', '/other', 'Two', 5)];
      const hits = await search({ q: 'needle', limit: 5, minScore: 1 });
      ok = hits.length === 1 && hits[0]?.sessionId === 's2';
    } else if (scenario === 'keyword_minscore_tail') {
      searchHits = Array.from({ length: 21 }, (_, index) =>
        hitOf(`s${index + 1}`, 'a1', '/work/sub', `S${index + 1}`, index === 20 ? 0.1 : 5),
      );
      const hits = await search({ q: 'needle', minScore: 1 });
      ok = hits.length === 20 && hits.every((hit) => hit.sessionId !== 's21');
    } else if (scenario === 'regex_basic') {
      const hits = await search({
        mode: 'regex',
        q: 'needle',
        pattern: 'needle',
        limit: 5,
        cwd: '/work/sub',
      });
      const first = hits[0];
      ok =
        hits.length === 1 &&
        first?.sessionId === 's1' &&
        first?.score === 2 &&
        first?.snippets.length === 2 &&
        first?.snippets[0]?.line === 1 &&
        first?.snippets[0]?.pointer?.startLine === 1;
    } else if (scenario === 'regex_filter') {
      const hits = await search({
        mode: 'regex',
        q: 'needle',
        pattern: 'needle',
        limit: 5,
        adapterId: 'a2',
        excludeSessionId: 's1',
      });
      ok = hits.length === 1 && hits[0]?.sessionId === 's2';
    } else if (scenario === 'native_search') {
      searchHits = [];
      const hits = await search({ q: 'needle', limit: 5 });
      ok =
        hits.length === 1 &&
        hits[0]?.sessionId === 's3' &&
        hits[0]?.score === 1 &&
        sourceSeen === 'native:a1' &&
        hits[0]?.snippets.length === 2;
    } else if (scenario === 'native_minscore') {
      searchHits = [];
      const hits = await search({ q: 'needle', limit: 5, minScore: 2 });
      ok = hits.length === 0;
    } else if (scenario === 'now_policy') {
      lastSearchNow = undefined;
      await policySearch({ q: 'needle', limit: 5 });
      const policyNow = lastSearchNow;
      await policySearch({ q: 'needle', limit: 5, now: 777 });
      ok = policyNow === 1_000_000 && lastSearchNow === 777;
    } else if (scenario === 'compile_fail') {
      const hits = await search({ q: 'needle', limit: 5 });
      ok = hits.length === 1 && hits[0]?.sessionId === 's1' && hits[0]?.snippets[0]?.pointer === undefined;
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
};

export const rankContractHolds = () => outcome !== 'fail';
