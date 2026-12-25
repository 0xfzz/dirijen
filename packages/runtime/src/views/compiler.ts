/**
 * View compiler facade: compiles cached IR from normalized messages, lowers to
 * the requested view, and exposes stable pointers/line slices.
 */
import type {
  Message,
  PointerResolution,
  RecallSource,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  ViewPointer,
} from '@dirijen/protocol';
import { assertNever, DirijenError } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import type { ViewLimits } from '../limits.ts';
import type { Redactor } from '../redact.ts';
import { buildTranscriptIr, type CompiledTranscript, emitNodes } from './ir.ts';
import {
  capLinesToTokens,
  lowerAdaptive,
  lowerBrief,
  patternFor,
  pointerRef,
  renderTransposed,
} from './lower.ts';
import { dedupePointers, pointerForNode, resolvePointerLines } from './pointers.ts';
import { countTokens } from './tokenizer.ts';

const MAX_CACHE = RUNTIME_DEFAULTS.views.compiledCacheEntries;

export interface CompileTranscriptInput {
  sessionId: string;
  messages: readonly Message[];
  projectionHeadSeq: number;
  source: RecallSource;
  redact?: boolean;
  redactor?: Redactor;
}

export interface TranscriptCompilerOptions {
  maxEntries?: number;
  /** Default redactor for compiles that do not pass an input-level override. */
  redactor?: Redactor;
}

export interface TranscriptCompiler {
  /** Default redactor configured for this compiler, when one was provided. */
  readonly redactor?: Redactor;
  /** Compile using this instance's bounded LRU cache. */
  compile(input: CompileTranscriptInput): CompiledTranscript;
  /** Drop cached transcripts for one session, or all sessions when omitted. */
  invalidate(sessionId?: string): void;
  /** Current number of cached transcripts. */
  readonly size: number;
}

interface CacheEntry {
  readonly sessionId: string;
  readonly compiled: CompiledTranscript;
}

/**
 * Stable serialization of a compilation input. Every message field/content is
 * covered (not just edge summaries) so a changed middle message can never
 * reuse a stale compiled transcript.
 */
function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `n:${String(value)}` : `n:${Object.is(value, -0) ? '-0' : String(value)}`;
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
  }
  return `${typeof value}:${String(value)}`;
}

function cacheKey(input: CompileTranscriptInput, redactorKey: string): string {
  return [
    stableSerialize(input.sessionId),
    String(input.projectionHeadSeq),
    stableSerialize(input.source),
    input.redact === true ? 'r' : 'p',
    redactorKey,
    stableSerialize(input.messages),
  ].join('|');
}

/**
 * Create an instance-owned compiled-view cache. Each runtime owns one compiler
 * so two runtime instances never share compiled transcripts or invalidation.
 */
export function createTranscriptCompiler(opts: TranscriptCompilerOptions = {}): TranscriptCompiler {
  const requested = opts.maxEntries ?? MAX_CACHE;
  const maxEntries = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : MAX_CACHE;
  const cache = new Map<string, CacheEntry>();
  // Redactor identity participates in cache keys without serializing functions:
  // two redactors with identical rules still stay distinct when their closures differ.
  const redactorKeys = new WeakMap<Redactor, number>();
  let nextRedactorKey = 1;
  const redactorKeyOf = (redactor: Redactor | undefined): string => {
    if (redactor === undefined) return 'default';
    let id = redactorKeys.get(redactor);
    if (id === undefined) {
      id = nextRedactorKey;
      nextRedactorKey += 1;
      redactorKeys.set(redactor, id);
    }
    return `redactor:${id}`;
  };

  const compile = (input: CompileTranscriptInput): CompiledTranscript => {
    const redactor = input.redactor ?? opts.redactor;
    const normalized: CompileTranscriptInput = {
      ...input,
      redact: input.redact ?? true,
      ...(redactor !== undefined ? { redactor } : {}),
    };
    const key = cacheKey(normalized, redactorKeyOf(redactor));
    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.compiled;
    }
    const compiled = buildTranscriptIr(normalized);
    cache.set(key, { sessionId: normalized.sessionId, compiled });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return compiled;
  };

  const invalidate = (sessionId?: string): void => {
    if (sessionId === undefined) {
      cache.clear();
      return;
    }
    for (const [key, entry] of cache) {
      if (entry.sessionId === sessionId) cache.delete(key);
    }
  };

  return {
    compile,
    invalidate,
    ...(opts.redactor !== undefined ? { redactor: opts.redactor } : {}),
    get size(): number {
      return cache.size;
    },
  };
}

/**
 * Stateless compatibility helper: compiles without a shared cache. Runtime code
 * owns a `createTranscriptCompiler()` instance; pass one to reuse its cache.
 */
export function compileTranscript(
  input: CompileTranscriptInput,
  compiler?: Pick<TranscriptCompiler, 'compile'>,
): CompiledTranscript {
  if (compiler !== undefined) return compiler.compile(input);
  return buildTranscriptIr({ ...input, redact: input.redact ?? true });
}

/**
 * Compatibility shim for the removed module-global cache. Pass the runtime's
 * compiler instance to invalidate its cache; without one this is a no-op.
 */
export function invalidateCompiledViews(
  sessionId?: string,
  compiler?: Pick<TranscriptCompiler, 'invalidate'>,
): void {
  compiler?.invalidate(sessionId);
}

function viewPointers(
  compiled: CompiledTranscript,
  key: 'content' | 'contentBrief' | 'contentView',
): ViewPointer[] {
  const pointers: ViewPointer[] = [];
  for (const node of compiled.nodes) {
    if (node.type === 'meta' || node.type === 'meta_header') continue;
    const content =
      key === 'content' ? node.content : key === 'contentBrief' ? node.contentBrief : node.contentView;
    if (content === undefined || content === null || content.length === 0) continue;
    const pointer = pointerForNode(compiled, node);
    if (pointer !== undefined) pointers.push(pointer);
  }
  return dedupePointers(pointers);
}

export function buildSessionView(
  compiled: CompiledTranscript,
  opts: SessionViewOptions = {},
  limits: Partial<ViewLimits> = {},
): SessionView {
  const requested = opts.view;
  const kind: SessionViewKind =
    requested ?? (opts.grep !== undefined || opts.query !== undefined ? 'adaptive' : 'brief');
  const totalLines = compiled.lines.length;
  const maxPatternLength = limits.maxPatternLength ?? RUNTIME_DEFAULTS.views.maxPatternLength;
  let lines: string[];
  let pointers: ViewPointer[];

  if (kind === 'full') {
    lines = [...compiled.lines];
    pointers = viewPointers(compiled, 'content');
  } else if (kind === 'brief') {
    lowerBrief(compiled, {
      ...(limits.truncateAssistant !== undefined && opts.truncateAssistant === undefined
        ? { truncateAssistant: limits.truncateAssistant }
        : {}),
      ...(limits.truncateUser !== undefined && opts.truncateUser === undefined
        ? { truncateUser: limits.truncateUser }
        : {}),
      ...(opts.truncateAssistant !== undefined ? { truncateAssistant: opts.truncateAssistant } : {}),
      ...(opts.truncateUser !== undefined ? { truncateUser: opts.truncateUser } : {}),
    });
    lines = emitNodes(compiled.nodes, 'contentBrief');
    pointers = viewPointers(compiled, 'contentBrief');
  } else if (kind === 'adaptive') {
    const pattern = patternFor(
      {
        ...(opts.grep !== undefined ? { grep: opts.grep } : {}),
        ...(opts.query !== undefined ? { query: opts.query } : {}),
      },
      maxPatternLength,
    );
    if (pattern === undefined) {
      lowerBrief(compiled, {});
      lines = emitNodes(compiled.nodes, 'contentBrief');
      pointers = viewPointers(compiled, 'contentBrief');
    } else {
      lowerAdaptive(compiled, pattern);
      lines = emitNodes(compiled.nodes, 'contentView');
      pointers = viewPointers(compiled, 'contentView');
    }
  } else if (kind === 'transposed') {
    const pattern = patternFor(
      {
        ...(opts.grep !== undefined ? { grep: opts.grep } : {}),
        ...(opts.query !== undefined ? { query: opts.query } : {}),
      },
      maxPatternLength,
    );
    if (pattern === undefined) {
      throw new DirijenError('INVALID_STATE', 'transposed view requires grep or query');
    }
    lines = renderTransposed(compiled, pattern);
    const matched: ViewPointer[] = [];
    for (const node of compiled.nodes) {
      if (!node.searchable) continue;
      if (!node.content.some((line) => pattern.test(line))) continue;
      const pointer = pointerForNode(compiled, node);
      if (pointer !== undefined) matched.push(pointer);
    }
    pointers = dedupePointers(matched);
  } else {
    return assertNever(kind, 'unhandled session view kind');
  }

  let truncated = false;
  if (opts.lines !== undefined) {
    const start = Math.max(1, Math.floor(opts.lines.start));
    const end = Math.max(start, Math.floor(opts.lines.end));
    const sliced = lines.slice(start - 1, end);
    if (sliced.length !== lines.length) truncated = true;
    lines = sliced;
  }

  if (opts.maxTokens !== undefined) {
    const capped = capLinesToTokens(
      lines,
      opts.maxTokens,
      compiled.sessionId,
      totalLines,
      kind === 'full' ? undefined : 1,
    );
    lines = capped.lines;
    truncated = truncated || capped.truncated;
  }

  const markdown = lines.join('\n');
  return {
    sessionId: compiled.sessionId,
    view: kind,
    source: compiled.source,
    projectionHeadSeq: compiled.projectionHeadSeq,
    markdown,
    lines,
    pointers,
    totalLines,
    tokens: countTokens(markdown),
    truncated,
    ...(compiled.compactSummary ? { compactSummary: true } : {}),
    redactionCount: compiled.redactionCount,
  };
}

export function resolveCompiledPointer(
  compiled: CompiledTranscript,
  pointer: {
    sessionId?: string;
    startLine: number;
    endLine: number;
    projectionHeadSeq?: number;
  },
  opts: { maxTokens?: number; contextLines?: number } = {},
): PointerResolution {
  return resolvePointerLines(compiled, pointer, opts);
}

export { pointerRef };
