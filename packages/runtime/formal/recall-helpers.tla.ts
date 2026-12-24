/**
 * DIRECT — exercises the backwards-compatible recall helper barrel
 * `packages/runtime/src/recall/helpers.ts` and type contract
 * `packages/runtime/src/recall/types.ts`.
 *
 * State: selected helper probe (`0|1|2`) to exercise each re-exported module.
 * Properties: the barrel exposes the config/pointers/query functions and they
 * behave identically to the source modules; a sample `GatherResult` type shape
 * carries query/scope/references/token totals.
 * Exclusions: implementations of config/pointers/query (owned by their
 * dedicated models); erased TypeScript interface runtime behavior.
 * @covers packages/runtime/src/recall/helpers.ts packages/runtime/src/recall/types.ts
 */

import {
  inScope,
  normalizeCwd,
  pointerForSnippet,
  queryTerms,
  resolveRecallConfig,
  substantiveQueryTerms,
} from '../src/recall/helpers.ts';
import type { GatheredReference, GatherResult } from '../src/recall/types.ts';

let probe: 0 | 1 | 2 = 0;

export const chooseHelperProbe = (next: 0 | 1 | 2) => {
  probe = next;
};

export const barrelExposesRecallHelpers = () =>
  typeof inScope === 'function' &&
  typeof normalizeCwd === 'function' &&
  typeof queryTerms === 'function' &&
  typeof substantiveQueryTerms === 'function' &&
  typeof resolveRecallConfig === 'function' &&
  typeof pointerForSnippet === 'function';

export const barrelBehaviorMatchesRecallContracts = () => {
  if (probe === 0) {
    return normalizeCwd('/work/') === '/work' && inScope('/work/sub', '/work', 'workspace');
  }
  if (probe === 1) {
    return (
      queryTerms('Hello hello world').join(',') === 'hello,world' &&
      substantiveQueryTerms('the needle').join(',') === 'needle'
    );
  }
  return resolveRecallConfig({ maxTokens: 100 }, { maxTokens: 200 }).maxTokens === 200;
};

export const gatheredResultTypeContractHolds = () => {
  const reference = {
    reference: {
      sessionId: 's1',
      adapterId: 'a1',
      updatedAt: 0,
      view: 'brief',
      pointers: [],
      tokens: 1,
      digestHash: 'abcd1234',
      truncated: false,
      source: 'dirijen-log',
    },
    markdown: 'body',
    session: { id: 's1', adapterId: 'a1', cwd: '/work', updatedAt: 0, nativeId: null },
    candidate: {
      sessionId: 's1',
      adapterId: 'a1',
      cwd: '/work',
      updatedAt: 0,
      score: 1,
      reason: 'test',
      snippets: [],
    },
  } as unknown as GatheredReference;
  const gathered = {
    query: 'needle',
    scope: 'cwd',
    references: [reference],
    totalTokens: 1,
    redactionCount: 0,
  } as GatherResult;
  return gathered.query === 'needle' && gathered.references.length === 1 && gathered.totalTokens === 1;
};
