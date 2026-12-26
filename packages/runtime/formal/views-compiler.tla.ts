/**
 * DIRECT — exercises `packages/runtime/src/views/compiler.ts`
 * (`compileTranscript`, per-instance cache/invalidation, `buildSessionView`,
 * `resolveCompiledPointer`, `invalidateCompiledViews`).
 *
 * State: requested view kind, grep/query selection, line-slice preset, and
 * token-budget preset.
 * Bounds: 4 view kinds × 4 query presets × 4 slice presets × 2 budget presets.
 * Properties: full views preserve every compiled line and pointers; brief/
 * adaptive/transposed views are deterministic and token-bounded; slice,
 * context-line, cursor-page, and token caps mark `truncated`; adaptive/
 * transposed require a pattern; repeated compilation in one compiler hits its
 * instance cache with identical lines; full-content keys recompile changed
 * middle messages; invalidation is per-session and per-instance; LRU caching
 * stays bounded and touches hits; pointer resolution clamps to full-view
 * bounds and reports stale heads; chunk manifests cover the rendered output
 * with stable coordinates/cursor round-trips; context lines expand slices
 * within full-view bounds; malformed cursors fail closed; injected redactors
 * participate in cache identity and redact their custom token shapes without
 * polluting default compilations.
 * Exclusions: UI rendering, store replay.
 * @covers packages/runtime/src/views/compiler.ts
 */
import type { Message, SessionViewOptions, ViewPointer } from '@dirijen/protocol';
import { createRedactor, REDACTED } from '../src/redact.ts';
import { buildSessionView, createTranscriptCompiler, resolveCompiledPointer } from '../src/views/compiler.ts';
import { countTokens } from '../src/views/tokenizer.ts';

type ViewKind = 'full' | 'brief' | 'adaptive' | 'transposed';
type QueryKind = 'none' | 'grep' | 'query' | 'bad';
type SliceKind = 'none' | 'range' | 'context' | 'cursor';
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
  if (sliceKind === 'context') {
    (opts as { lines?: { start: number; end: number } }).lines = { start: 2, end: 2 };
    (opts as { contextLines?: number }).contextLines = 1;
  }
  if (sliceKind === 'cursor') (opts as { cursor?: string }).cursor = 'chunk:1';
  if (budgetKind === 'tiny') (opts as { maxTokens?: number }).maxTokens = 2;
  return opts;
};

const viewCheckHolds = (): boolean => {
  const compiler = createTranscriptCompiler();
  const compiled = compiler.compile(input(false));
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
    if (sliceKind === 'context' && !view.truncated) return false;
    if (sliceKind === 'context' && budgetKind === 'none' && view.lines.length !== 3) return false;
    if (sliceKind === 'cursor') {
      if (view.cursor !== 'chunk:1') return false;
      const chunks = view.chunks ?? [];
      if (chunks.length !== 1) return false;
      const first = chunks[0];
      if (first === undefined) return false;
      if (first.cursor !== 'chunk:1' || first.startLine !== 1) return false;
      if (first.lineCount < 1) return false;
      if (budgetKind === 'none' && view.lines.length !== first.lineCount) return false;
    }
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
  const cacheSize = (instance: ReturnType<typeof createTranscriptCompiler>): number => instance.size;
  const compiler = createTranscriptCompiler();
  const first = compiler.compile(input(true));
  const second = compiler.compile(input(true));
  if (first !== second) return false;
  if (first.lines.join('\n') !== second.lines.join('\n')) return false;

  // Full-content key: same edges/head/seqs but a changed middle message must recompile.
  const changedMessages = messages.map((message, index) =>
    index === 1 ? { ...message, blocks: [{ type: 'text' as const, text: 'hello changed middle' }] } : message,
  );
  const changed = compiler.compile({ ...input(true), messages: changedMessages });
  if (changed === first) return false;
  if (changed.lines.join('\n') === first.lines.join('\n')) return false;
  if (!changed.lines.join('\n').includes('hello changed middle')) return false;

  // Per-session invalidation drops only that session; recompilation matches content.
  const other = compiler.compile({ ...input(true), sessionId: 's2' });
  if (other === first) return false;
  compiler.invalidate('s1');
  if (compiler.size !== 1) return false;
  const third = compiler.compile(input(true));
  if (third === first) return false;
  if (third.lines.join('\n') !== first.lines.join('\n')) return false;

  // Separate compiler instances never share cached objects or invalidation.
  const isolated = createTranscriptCompiler();
  const isolatedFirst = isolated.compile(input(true));
  if (isolatedFirst === third) return false;
  compiler.invalidate();
  if (cacheSize(compiler) !== 0) return false;
  if (cacheSize(isolated) !== 1) return false;
  if (isolated.compile(input(true)) !== isolatedFirst) return false;

  // Bounded LRU: hits refresh recency, overflow evicts the least recent.
  const bounded = createTranscriptCompiler({ maxEntries: 2 });
  const a = bounded.compile({ ...input(false), sessionId: 'a' });
  const b = bounded.compile({ ...input(false), sessionId: 'b' });
  if (bounded.compile({ ...input(false), sessionId: 'a' }) !== a) return false;
  const c = bounded.compile({ ...input(false), sessionId: 'c' });
  if (cacheSize(bounded) !== 2) return false;
  if (bounded.compile({ ...input(false), sessionId: 'a' }) !== a) return false;
  if (bounded.compile({ ...input(false), sessionId: 'b' }) === b) return false;
  return cacheSize(bounded) === 2 && c !== a;
};

const redactorCacheCheckHolds = (): boolean => {
  const compiler = createTranscriptCompiler();
  const messagesWithToken: Message[] = [
    {
      id: 'r1',
      seq: 1,
      role: 'user',
      blocks: [{ type: 'text', text: 'keep hosttok_ABCDEFGH123 private' }],
    } as Message,
  ];
  const baseInput = { ...input(true), messages: messagesWithToken };
  const defaultCompiled = compiler.compile(baseInput);
  const redactor = createRedactor([
    {
      id: 'synthetic-host-token',
      pattern: /hosttok_[A-Za-z0-9]{8,}/g,
      replace: () => REDACTED,
    },
  ]);
  const customCompiled = compiler.compile({ ...baseInput, redactor });
  if (defaultCompiled === customCompiled) return false;
  if (!defaultCompiled.lines.join('\n').includes('hosttok_ABCDEFGH123')) return false;
  if (customCompiled.lines.join('\n').includes('hosttok_ABCDEFGH123')) return false;
  if (!customCompiled.lines.join('\n').includes(REDACTED)) return false;
  if (compiler.size !== 2) return false;
  if (compiler.compile({ ...baseInput, redactor }) !== customCompiled) return false;
  return true;
};

const pointerCheckHolds = (): boolean => {
  const compiler = createTranscriptCompiler();
  const compiled = compiler.compile(input(false));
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

const chunkAndContextCheckHolds = (): boolean => {
  const compiler = createTranscriptCompiler();
  const compiled = compiler.compile(input(false));
  const base = buildSessionView(compiled, { view: 'full' });
  const chunks = base.chunks ?? [];
  if (chunks.length !== 1) return false;
  const first = chunks[0];
  if (first === undefined) return false;
  if (first.index !== 1 || first.startLine !== 1 || first.endLine !== base.lines.length) return false;
  if (first.lineCount !== base.lines.length) return false;
  if (first.wordCount !== countTokens(base.lines.join('\n'))) return false;
  if (first.cursor !== 'chunk:1') return false;
  const paged = buildSessionView(compiled, { view: 'full', cursor: 'chunk:1' });
  if (paged.cursor !== 'chunk:1' || paged.nextCursor !== undefined) return false;
  if (paged.lines.join('|') !== base.lines.join('|')) return false;
  if (paged.totalLines !== base.totalLines) return false;
  const zoom = buildSessionView(compiled, {
    view: 'full',
    lines: { start: 2, end: 2 },
    contextLines: 1,
  });
  if (zoom.lines.length !== 3) return false;
  if (zoom.lines[0] !== base.lines[0]) return false;
  if (!zoom.truncated) return false;
  const wide = buildSessionView(compiled, {
    view: 'full',
    lines: { start: 1, end: base.totalLines },
    contextLines: 5,
  });
  if (wide.lines.length !== base.lines.length || wide.truncated) return false;
  let rejected = false;
  try {
    buildSessionView(compiled, { view: 'full', cursor: 'bogus' });
  } catch (error) {
    rejected = (error as { code?: string }).code === 'INVALID_STATE';
  }
  return rejected;
};

export const runCompilerChecks = () => {
  compilerResult =
    viewCheckHolds() &&
    cacheCheckHolds() &&
    redactorCacheCheckHolds() &&
    pointerCheckHolds() &&
    chunkAndContextCheckHolds()
      ? 'ok'
      : 'fail';
};

export const compilerCheckHolds = () => compilerResult !== 'fail';

export const compileCacheRoundTripIsStable = () => compilerResult !== 'fail';

export const pointerResolutionRespectsHeadAndBounds = () => compilerResult !== 'fail';
