/**
 * DIRECT — exercises `packages/runtime/src/recall/digest.ts`
 * (`digestFromView`): character-based trimming and metadata forwarding.
 *
 * State: input markdown size preset, `maxChars` preset, incoming truncated
 * flag, view kind, and redaction count.
 * Bounds: 4 markdown lengths, 4 maxChars presets (including absent), 2
 * truncated flags, 4 view kinds, redaction 0|2.
 * Properties: `maxChars` clamps to at least 200 chars; over-limit markdown is
 * cut and the truncation marker added; output chars equal the returned
 * markdown length; view/pointers/headSeq/tokens/redaction are forwarded;
 * untrimmed content is unchanged.
 * Exclusions: session transcript construction and digest selection (modeled by
 * `recall.tla.ts`).
 * @covers packages/runtime/src/recall/digest.ts
 */
import type { Session, SessionDigestOpts, SessionView, ViewPointer } from '@dirijen/protocol';
import { digestFromView } from '../src/recall/digest.ts';

type MarkdownKind = 'empty' | 'short' | 'limit' | 'long';
type MaxCharsKind = 'absent' | 'tiny' | 'middle' | 'generous';
type ViewKind = 'full' | 'brief' | 'adaptive' | 'transposed';

let markdownKind: MarkdownKind = 'short';
let maxCharsKind: MaxCharsKind = 'absent';
let incomingTruncated: 0 | 1 = 0;
let viewKind: ViewKind = 'full';
let redactionCount: 0 | 2 = 0;

export const chooseDigestInput = (
  markdown: MarkdownKind,
  maxChars: MaxCharsKind,
  truncated: 0 | 1,
  view: ViewKind,
  redactions: 0 | 2,
) => {
  markdownKind = markdown;
  maxCharsKind = maxChars;
  incomingTruncated = truncated;
  viewKind = view;
  redactionCount = redactions;
};

const markdownOf = (): string => {
  if (markdownKind === 'empty') return '';
  if (markdownKind === 'short') return 'short view';
  if (markdownKind === 'limit') return 'a'.repeat(200);
  return 'b'.repeat(300);
};

const maxCharsOf = (): number | undefined => {
  if (maxCharsKind === 'absent') return undefined;
  if (maxCharsKind === 'tiny') return 50;
  if (maxCharsKind === 'middle') return 250;
  return 500;
};

const pointer: ViewPointer = {
  sessionId: 's1',
  view: 'full',
  startLine: 1,
  endLine: 2,
  projectionHeadSeq: 4,
  source: 'dirijen-log',
};

const viewOf = (): SessionView => ({
  sessionId: 's1',
  view: viewKind,
  source: 'dirijen-log',
  projectionHeadSeq: 4,
  markdown: markdownOf(),
  lines: [],
  pointers: [pointer],
  totalLines: 2,
  tokens: 3,
  truncated: incomingTruncated === 1,
  redactionCount,
});

const session = { id: 's1' } as Session;

export const digestTruncationContract = () => {
  const input = viewOf();
  const maxChars = maxCharsOf();
  const result = digestFromView(session, input, {
    ...(maxChars !== undefined ? { maxChars } : {}),
  } as SessionDigestOpts);
  const effective = maxChars === undefined ? undefined : Math.max(200, Math.floor(maxChars));
  const shouldTruncate = effective !== undefined && input.markdown.length > effective;
  const expectedMarkdown = shouldTruncate
    ? `${input.markdown.slice(0, effective as number)}\n...(truncated)`
    : input.markdown;
  return (
    result.markdown === expectedMarkdown &&
    result.chars === result.markdown.length &&
    result.truncated === (input.truncated || shouldTruncate) &&
    result.view === viewKind &&
    result.pointers.length === 1 &&
    result.pointers[0]?.sessionId === 's1'
  );
};

export const digestForwardsMetadata = () => {
  const result = digestFromView(session, viewOf(), {});
  return (
    result.projectionHeadSeq === 4 &&
    result.tokens === 3 &&
    result.redactionCount === redactionCount &&
    result.view === viewKind &&
    result.chars === result.markdown.length
  );
};
