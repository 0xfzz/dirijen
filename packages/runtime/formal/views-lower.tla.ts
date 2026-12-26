/**
 * DIRECT — exercises transcript lowering, chunk helpers, and regex safety in
 * `packages/runtime/src/views/lower.ts` (pointer formatting, pointer pairs,
 * nodeRange, compileSafePattern, patternFor, lowerBrief, lowerAdaptive,
 * findMatches, renderTransposed, capLinesToTokens, buildViewChunks, cursor
 * parsing).
 *
 * State: pattern preset, line-range preset, and view kind.
 * Bounds: 6 pattern presets × 3 line presets × 4 view kinds.
 * Properties: pointer strings use inclusive line ranges and VCC-style pointer
 * pairs; invalid/empty/NUL/long/nested-quantifier patterns throw DirijenError
 * INVALID_STATE; g/y flags are stripped and keyword queries become
 * case-insensitive escaped unions; lowered views only select/annotate existing
 * nodes and preserve full line numbering (adaptive headers carry no attached
 * pointer; transposed puts the pointer before the role/block tag); token caps
 * append a truncation pointer and stay bounded; chunk manifests cover lines
 * contiguously with deterministic cursor/line/word metadata.
 * Exclusions: rendered Markdown/UI styling, actual transcript IR construction
 * (compiler model exercises it).
 * @covers packages/runtime/src/views/lower.ts
 */
import type { Message } from '@dirijen/protocol';
import { compileTranscript, invalidateCompiledViews } from '../src/views/compiler.ts';
import {
  bracketPointer,
  buildViewChunks,
  capLinesToTokens,
  compileSafePattern,
  DEFAULT_TRUNCATE_ASSISTANT,
  DEFAULT_TRUNCATE_USER,
  findMatches,
  lowerAdaptive,
  lowerBrief,
  nodeRange,
  parenPointer,
  parseViewChunkCursor,
  patternFor,
  pointerPair,
  pointerRef,
  renderTransposed,
} from '../src/views/lower.ts';

type PatternKind = 'safe' | 'keyword' | 'empty' | 'nul' | 'long' | 'nested';
type ViewKind = 'full' | 'brief' | 'adaptive' | 'transposed';

let patternKind: PatternKind = 'safe';
let viewKind: ViewKind = 'full';
let lowerResult: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseLowerCase = (pattern: PatternKind, view: ViewKind) => {
  patternKind = pattern;
  viewKind = view;
  lowerResult = 'idle';
};

const messages: Message[] = [
  {
    id: 'm1',
    seq: 1,
    role: 'user',
    blocks: [{ type: 'text', text: 'hello world' }],
  } as Message,
  {
    id: 'm2',
    seq: 2,
    role: 'assistant',
    blocks: [
      { type: 'thinking', text: 'thinking hard' },
      { type: 'text', text: 'hello again' },
    ],
  } as Message,
];

const patternOf = (): string => {
  if (patternKind === 'keyword') return 'hello world';
  if (patternKind === 'empty') return '';
  if (patternKind === 'nul') return 'a\0b';
  if (patternKind === 'long') return 'a'.repeat(501);
  if (patternKind === 'nested') return '(a+)+';
  return 'hello';
};

export const pointerAndRangeFormattingContract = () =>
  pointerRef('s1', 5, 5) === 's1:L5' &&
  pointerRef('s1', 5, 2) === 's1:L5' &&
  pointerRef('s1', 2, 4) === 's1:L2-L4' &&
  bracketPointer('s1', 2, 4) === '[s1:L2-L4]' &&
  parenPointer('s1', 2, 4) === '(s1:L2-L4)' &&
  pointerPair('s1', { start: 2, end: 4 }) === '(s1:L2-L4)' &&
  pointerPair('s1', { start: 2, end: 4 }, { start: 7, end: 9 }) === '(s1:L2-L4,L7-L9)' &&
  pointerPair('s1', { start: 2, end: 2 }, { start: 7, end: 7 }) === '(s1:L2,L7)' &&
  nodeRange({ startLine: 2, endLine: 4 })?.start === 3 &&
  nodeRange({ startLine: 2, endLine: 4 })?.end === 5 &&
  nodeRange({}) === undefined &&
  nodeRange({ startLine: 1 }) === undefined;

export const safePatternValidationContract = () => {
  const text = patternOf();
  const invalid =
    patternKind === 'empty' || patternKind === 'nul' || patternKind === 'long' || patternKind === 'nested';
  try {
    const regex = compileSafePattern(text, 'gi');
    if (invalid) return false;
    if (regex.global || regex.sticky) return false;
    if (patternKind === 'safe' && !regex.test('hello')) return false;
    if (patternKind === 'keyword') {
      const keyword = patternFor({ query: 'hello world' });
      return keyword?.test('HELLO') === true && keyword.ignoreCase;
    }
    return true;
  } catch (error) {
    return invalid && (error as { code?: string }).code === 'INVALID_STATE';
  }
};

export const patternForFallsBackAndValidates = () => {
  if (patternKind === 'keyword') {
    const keyword = patternFor({ query: 'hello world' });
    return keyword?.test('HELLO') === true && keyword.ignoreCase;
  }
  if (patternKind === 'safe') return patternFor({ grep: 'hello' })?.test('hello') === true;
  if (patternKind === 'empty') return patternFor({}) === undefined;
  try {
    patternFor({ grep: patternOf() });
    return false;
  } catch (error) {
    return (error as { code?: string }).code === 'INVALID_STATE';
  }
};

export const runLoweredViewCheck = () => {
  invalidateCompiledViews();
  const compiled = compileTranscript({
    sessionId: 's1',
    messages,
    projectionHeadSeq: 2,
    source: 'dirijen-log',
    redact: false,
  });
  const before = compiled.nodes.length;
  const fullBefore = compiled.lines.length;
  const pattern = compileSafePattern(patternKind === 'keyword' ? 'hello|world' : 'hello', 'i');
  let ok = true;
  if (viewKind === 'brief') {
    lowerBrief(compiled, {
      truncateAssistant: DEFAULT_TRUNCATE_ASSISTANT,
      truncateUser: DEFAULT_TRUNCATE_USER,
    });
    const briefHeader = compiled.nodes[0];
    if (briefHeader?.contentBrief?.[0] !== '[user]') ok = false;
  }
  if (viewKind === 'adaptive') {
    lowerAdaptive(compiled, pattern);
    if (findMatches(compiled, pattern).length === 0) ok = false;
    const header = compiled.nodes[0];
    if (header?.contentView?.[0] !== '[user]') ok = false;
  }
  if (viewKind === 'transposed') {
    const lines = renderTransposed(compiled, pattern);
    if (!Array.isArray(lines)) ok = false;
    if (lines.length === 0) ok = false;
    if (lines[0]?.slice(0, 1) !== '(') ok = false;
    if (!lines.some((line) => line.includes('['))) ok = false;
  }
  if (compiled.nodes.length !== before || compiled.lines.length !== fullBefore) ok = false;
  const capped = capLinesToTokens(['a '.repeat(200)], 10, 's1', 4, 2);
  if (
    !capped.truncated ||
    capped.lines.length < 1 ||
    !capped.lines[capped.lines.length - 1]?.includes('...(truncated from s1:L')
  ) {
    ok = false;
  }
  const chunks = buildViewChunks(['a b', 'c d', 'e f'], { chunkLines: 2 });
  if (chunks.length !== 2) ok = false;
  if (chunks[0]?.index !== 1 || chunks[0]?.startLine !== 1 || chunks[0]?.endLine !== 2) ok = false;
  if (chunks[0]?.lineCount !== 2 || chunks[0]?.wordCount !== 4 || chunks[0]?.cursor !== 'chunk:1') ok = false;
  if (chunks[1]?.index !== 2 || chunks[1]?.startLine !== 3 || chunks[1]?.endLine !== 3) ok = false;
  if (chunks[1]?.lineCount !== 1 || chunks[1]?.wordCount !== 2 || chunks[1]?.cursor !== 'chunk:2') ok = false;
  if (parseViewChunkCursor('chunk:2') !== 2 || parseViewChunkCursor('bad') !== undefined) ok = false;
  if (buildViewChunks([], { chunkLines: 2 }).length !== 0) ok = false;
  lowerResult = ok ? 'ok' : 'fail';
  invalidateCompiledViews();
};

export const loweredViewsCheckHolds = () => lowerResult !== 'fail';
