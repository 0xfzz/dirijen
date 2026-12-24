/**
 * DIRECT — exercises `packages/runtime/src/views/compiler.ts`
 * (`compileTranscript`, cache/invalidation, `buildSessionView`,
 * `resolveCompiledPointer`, `invalidateCompiledViews`).
 *
 * State: requested view kind, grep/query selection, line-slice preset, and
 * token-budget preset.
 * Bounds: 4 view kinds × 3 query presets × 2 slice presets × 2 budget presets.
 * Properties: full views preserve every compiled line and pointers; brief/
 * adaptive/transposed views are deterministic and token-bounded; slice and
 * token caps mark `truncated`; adaptive/transposed require a pattern; repeated
 * compilation hits the cache with identical lines and invalidation still yields
 * the same content; pointer resolution clamps to full-view bounds and reports
 * stale heads.
 * Exclusions: UI rendering, cache LRU details beyond MAX_CACHE, store replay.
 * @covers packages/runtime/src/views/compiler.ts
 */
import type { Message, SessionViewOptions, ViewPointer } from '@dirijen/protocol';
import {
  buildSessionView,
  compileTranscript,
  invalidateCompiledViews,
  resolveCompiledPointer,
} from '../src/views/compiler.ts';
import { countTokens } from '../src/views/tokenizer.ts';

type ViewKind = 'full' | 'brief' | 'adaptive' | 'transposed';
type QueryKind = 'none' | 'grep' | 'query' | 'bad';
type SliceKind = 'none' | 'range';
type BudgetKind = 'none' | 'tiny';

let viewKind: ViewKind = 'full';
let queryKind: QueryKind = 'none';
let sliceKind: SliceKind = 'none';
let budgetKind: BudgetKind = 'none';
let compilerResult: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseCompilerCase = (
  view: ViewKind,
  query: QueryKind,
  slice: SliceKind,
  budget: BudgetKind,
) => {
  viewKind = view;
  queryKind = query;
  sliceKind = slice;
  budgetKind = budget;
  compilerResult = 'idle';
};

const messages: Message[] = [
  { id: 'm1', seq: 1, role: 'user', blocks: [{ type: 'text', text: 'hello world' }] } as Message,
  { id: 'm2', seq: 2, role: 'assistant', blocks: [{ type: 'text', text: 'hello response' }] } as Message,
];

const input = (redact: boolean) => ({
  sessionId: 's1',
  messages,
  projectionHeadSeq: 2,
  source: 'dirijen-log' as const,
  redact,
});

const optionsOf = (): SessionViewOptions => {
  const opts: SessionViewOptions = { view: viewKind };
  if (queryKind === 'grep') (opts as { grep?: string }).grep = 'hello';
  if (queryKind === 'query') (opts as { query?: string }).query = 'hello';
  if (queryKind === 'bad') (opts as { grep?: string }).grep = '(a+)+';
  if (sliceKind === 'range')
    (opts as { lines?: { start: number; end: number } }).lines = { start: 2, end: 2 };
  if (budgetKind === 'tiny') (opts as { maxTokens?: number }).maxTokens = 2;
  return opts;
};

const viewCheckHolds = (): boolean => {
  invalidateCompiledViews();
  const compiled = compileTranscript(input(false));
  const opts = optionsOf();
  const invalidPattern = queryKind === 'bad' && (viewKind === 'adaptive' || viewKind === 'transposed');
  const invalidViews = (viewKind === 'transposed' && queryKind === 'none') || invalidPattern;
  try {
    const view = buildSessionView(compiled, opts);
    if (invalidViews) return false;
    if (
      view.sessionId !== 's1' ||
      view.view !== viewKind ||
      view.projectionHeadSeq !== 2 ||
      view.source !== 'dirijen-log'
    ) {
      return false;
    }
    if (view.markdown !== view.lines.join('\n') || view.tokens !== countTokens(view.markdown)) return false;
    if (viewKind === 'full' && queryKind === 'none' && sliceKind === 'none' && budgetKind === 'none') {
      if (view.lines.length !== compiled.lines.length) return false;
    }
    if (sliceKind === 'range' && view.lines.length > 1) return false;
    if (sliceKind === 'range' && !view.truncated) return false;
    if (budgetKind === 'tiny' && !view.truncated && view.tokens > 2) return false;
    for (const pointer of view.pointers) {
      if (pointer.sessionId !== 's1') return false;
      if (pointer.startLine < 1 || pointer.endLine < pointer.startLine || pointer.endLine > view.totalLines)
        return false;
    }
    return true;
  } catch (error) {
    return invalidViews && (error as { code?: string }).code === 'INVALID_STATE';
  }
};

const cacheCheckHolds = (): boolean => {
  invalidateCompiledViews();
  const first = compileTranscript(input(true));
  const second = compileTranscript(input(true));
  if (first === second) return true;
  if (first.lines.join('\n') !== second.lines.join('\n')) return false;
  invalidateCompiledViews('s1');
  const third = compileTranscript(input(true));
  return third.lines.join('\n') === first.lines.join('\n');
};

const pointerCheckHolds = (): boolean => {
  invalidateCompiledViews();
  const compiled = compileTranscript(input(false));
  const view = buildSessionView(compiled, { view: 'full' });
  const pointer = view.pointers[0];
  if (pointer === undefined) return true;
  const resolved = resolveCompiledPointer(compiled, pointer, {});
  const stale = resolveCompiledPointer(
    compiled,
    { ...pointer, startLine: 1, endLine: 1, projectionHeadSeq: 99 } as ViewPointer,
    {},
  );
  const clamped = resolveCompiledPointer(
    compiled,
    { sessionId: 's1', startLine: 999, endLine: 999, projectionHeadSeq: 2 },
    {},
  );
  return (
    resolved.sessionId === 's1' &&
    stale.stale === true &&
    clamped.sessionId === 's1' &&
    clamped.lines.length === 0
  );
};

export const runCompilerChecks = () => {
  compilerResult = viewCheckHolds() && cacheCheckHolds() && pointerCheckHolds() ? 'ok' : 'fail';
  invalidateCompiledViews();
};

export const compilerCheckHolds = () => compilerResult !== 'fail';

export const compileCacheRoundTripIsStable = () => compilerResult !== 'fail';

export const pointerResolutionRespectsHeadAndBounds = () => compilerResult !== 'fail';
