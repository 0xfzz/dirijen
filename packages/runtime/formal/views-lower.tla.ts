/**
 * DIRECT — exercises transcript lowering and regex safety in
 * `packages/runtime/src/views/lower.ts` (pointer formatting, nodeRange,
 * compileSafePattern, patternFor, lowerBrief, lowerAdaptive, findMatches,
 * renderTransposed, capLinesToTokens).
 *
 * State: pattern preset, line-range preset, and view kind.
 * Bounds: 6 pattern presets × 3 line presets × 4 view kinds.
 * Properties: pointer strings use inclusive line ranges; invalid/empty/NUL/
 * long/nested-quantifier patterns throw DirijenError INVALID_STATE; g/y flags
 * are stripped and keyword queries become case-insensitive escaped unions;
 * lowered views only select/annotate existing nodes and preserve full line
 * numbering; token caps append a truncation pointer and stay bounded.
 * Exclusions: rendered Markdown/UI styling, actual transcript IR construction
 * (compiler model exercises it).
 * @covers packages/runtime/src/views/lower.ts
 */
import type { Message } from '@dirijen/protocol';
import { compileTranscript, invalidateCompiledViews } from '../src/views/compiler.ts';
import {
  bracketPointer,
  capLinesToTokens,
  compileSafePattern,
  DEFAULT_TRUNCATE_ASSISTANT,
  DEFAULT_TRUNCATE_USER,
  findMatches,
  lowerAdaptive,
  lowerBrief,
  nodeRange,
  parenPointer,
  patternFor,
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
  if (viewKind === 'brief')
    lowerBrief(compiled, {
      truncateAssistant: DEFAULT_TRUNCATE_ASSISTANT,
      truncateUser: DEFAULT_TRUNCATE_USER,
    });
  if (viewKind === 'adaptive') {
    lowerAdaptive(compiled, pattern);
    if (findMatches(compiled, pattern).length === 0) ok = false;
  }
  if (viewKind === 'transposed') {
    const lines = renderTransposed(compiled, pattern);
    if (!Array.isArray(lines)) ok = false;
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
  lowerResult = ok ? 'ok' : 'fail';
  invalidateCompiledViews();
};

export const loweredViewsCheckHolds = () => lowerResult !== 'fail';
