/**
 * DIRECT — exercises the session digest renderer in
 * `packages/runtime/src/recall.ts` (`buildDigest`).
 *
 * State: digest option preset (default, lastTurns 0/1, aroundSeq 1/99, query
 * match/miss), maxChars preset, and title presence.
 * Bounds: 8 option cases × 3 maxChars presets × 2 title cases.
 * Properties: selected messages follow last-turn/around-seq/query-hit rules
 * (falling back to latest turns on a query miss); the header includes id,
 * adapter, cwd, date, and optional title; blocks render text/thinking/tool/error
 * with clipping; maxChars clamps to at least 200 and appends the truncation
 * marker exactly when cut; `truncated`/`chars` match the returned markdown.
 * Exclusions: compaction/attention/other block families beyond fixtures, Date
 * clock handling (updatedAt fixed to epoch), UI rendering.
 * @covers packages/runtime/src/recall.ts
 */
import type { Message, Session, SessionDigestOpts } from '@dirijen/protocol';
import { buildDigest } from '../src/recall.ts';

type OptsKind =
  | 'default'
  | 'last_zero'
  | 'last_one'
  | 'around_one'
  | 'around_hi'
  | 'query_hit'
  | 'query_miss';
type MaxCharsKind = 'default' | 'tiny' | 'large';
type TitleKind = 'present' | 'absent';

let optsKind: OptsKind = 'default';
let maxCharsKind: MaxCharsKind = 'default';
let titleKind: TitleKind = 'present';

export const chooseDigest = (opts: OptsKind, max: MaxCharsKind, title: TitleKind) => {
  optsKind = opts;
  maxCharsKind = max;
  titleKind = title;
};

const messages: Message[] = [
  {
    id: 'm1',
    seq: 1,
    role: 'user',
    blocks: [{ type: 'text', text: 'first prompt' }],
  } as Message,
  {
    id: 'm2',
    seq: 2,
    role: 'assistant',
    blocks: [
      { type: 'text', text: 'reply with needle' },
      { type: 'thinking', text: 't'.repeat(900) },
      {
        type: 'tool_call',
        id: 'tool1',
        name: 'read',
        title: 'Read file',
        status: 'ok',
        input: { path: 'a.ts' },
      },
    ],
  } as Message,
  {
    id: 'm3',
    seq: 3,
    role: 'assistant',
    agentId: 'sub',
    blocks: [{ type: 'error', message: 'boom' }],
  } as Message,
  {
    id: 'm4',
    seq: 4,
    role: 'user',
    blocks: [{ type: 'text', text: 'second prompt' }],
  } as Message,
];

const sessionOf = (): Session =>
  ({
    id: 's1',
    adapterId: 'a1',
    cwd: '/work',
    updatedAt: 0,
    ...(titleKind === 'present' ? { title: 'Session title' } : {}),
  }) as unknown as Session;

const optsOf = (): SessionDigestOpts => {
  if (optsKind === 'last_zero') return { lastTurns: 0 };
  if (optsKind === 'last_one') return { lastTurns: 1 };
  if (optsKind === 'around_one') return { aroundSeq: 1 };
  if (optsKind === 'around_hi') return { aroundSeq: 99 };
  if (optsKind === 'query_hit') return { query: 'needle' };
  if (optsKind === 'query_miss') return { query: 'absent' };
  return {};
};

const maxOf = (): number | undefined =>
  maxCharsKind === 'default' ? undefined : maxCharsKind === 'tiny' ? 50 : 20_000;

export const digestSelectionAndHeaderContract = () => {
  const session = sessionOf();
  const opts = optsOf();
  const max = maxOf();
  const digest = buildDigest(session, messages, {
    ...opts,
    ...(max !== undefined ? { maxChars: max } : {}),
  });
  const md = digest.markdown;
  const titleOk = titleKind === 'present' ? md.includes('# Session title') : md.includes('# s1');
  if (
    !titleOk ||
    !md.includes('- id: s1') ||
    !md.includes('- adapter: a1') ||
    !md.includes('- cwd: /work') ||
    !md.includes('- updated: 1970-01-01')
  ) {
    return false;
  }
  if (digest.truncated) {
    return digest.chars === md.length && md.endsWith('\n…[truncated]');
  }
  if (optsKind === 'last_zero') {
    if (md.includes('first prompt') || md.includes('second prompt')) return false;
  } else if (optsKind === 'last_one') {
    if (md.includes('first prompt') || !md.includes('second prompt')) return false;
  } else if (optsKind === 'around_one') {
    if (!md.includes('first prompt') || md.includes('second prompt')) return false;
  } else if (optsKind === 'around_hi') {
    if (md.includes('first prompt') || !md.includes('second prompt') || !md.includes('boom')) return false;
  } else if (optsKind === 'query_hit') {
    if (!md.includes('reply with needle') || !md.includes('first prompt') || md.includes('second prompt'))
      return false;
  } else if (optsKind === 'query_miss') {
    if (!md.includes('first prompt') || !md.includes('second prompt')) return false;
  } else if (!md.includes('first prompt') || !md.includes('second prompt')) {
    return false;
  }
  if (titleKind === 'absent' && !md.includes('# s1')) return false;
  return (
    digest.sessionId === 's1' && digest.adapterId === 'a1' && digest.cwd === '/work' && digest.updatedAt === 0
  );
};

export const digestRenderingAndBudgetContract = () => {
  const session = sessionOf();
  const opts = optsOf();
  const max = maxOf();
  const digest = buildDigest(session, messages, {
    ...opts,
    ...(max !== undefined ? { maxChars: max } : {}),
  });
  const md = digest.markdown;
  const effectiveMax = max === undefined ? 6000 : Math.max(200, Math.floor(max));
  const expectedTruncated = md.length > effectiveMax;
  if (digest.chars !== md.length) return false;
  if (digest.truncated !== expectedTruncated) return false;
  if (expectedTruncated) {
    return md.endsWith('\n…[truncated]') && md.length === effectiveMax + '\n…[truncated]'.length;
  }
  if (optsKind === 'default' || optsKind === 'query_miss') {
    if (!md.includes('## assistant (sub)')) return false;
    if (!md.includes('- error: boom')) return false;
    if (!md.includes('- tool read(Read file) -> ok')) return false;
    if (!md.includes('[thinking] tttt')) return false;
    if (md.includes('t'.repeat(801))) return false;
  }
  return true;
};
