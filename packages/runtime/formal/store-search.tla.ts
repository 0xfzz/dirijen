/**
 * DIRECT — exercises `packages/runtime/src/store-search.ts`
 * (`extractIndexText`), protocol's `isDeltaStreamItem` and shared `excerptAround`/`stringifyValue`
 * from `src/text.ts`.
 *
 * State: `lastExtract` selects one of 15 stream-item shapes; `lastExcerpt`
 * selects one of 5 excerpt bodies/terms.
 * Bounds: fixed literal fixtures.
 * Properties: indexable events map to the expected role/block type/text;
 * non-indexable runtime/empty/absent-session items return null; excerpts
 * collapse whitespace, stay bounded, include the earliest matching term, and
 * respect the generated ellipsis boundaries; stringifyValue preserves strings
 * and stringifies objects/nullish predictably; delta items expose their delta kind.
 * Exclusions: SQLite FTS queries, chunk scanning, Unicode case folding beyond
 * the covered fixtures.
 */
import type { StreamItem } from '@dirijen/protocol';
import { isDeltaStreamItem } from '@dirijen/protocol';
import { extractIndexText } from '../src/store-search.ts';
import { excerptAround, stringifyValue } from '../src/text.ts';

type ExtractCase =
  | 'prompt'
  | 'prompt_empty'
  | 'runtime_other'
  | 'text_delta'
  | 'text_empty'
  | 'thinking_delta'
  | 'tool_call'
  | 'tool_result'
  | 'diff'
  | 'turn_completed'
  | 'error'
  | 'compaction'
  | 'session_info'
  | 'info_empty'
  | 'no_session';

type ExcerptCase = 'start' | 'middle' | 'end' | 'no_match' | 'whitespace';

interface ExpectedExtract {
  text: string;
  role: string;
  blockType?: string;
}

const runtimeItem = (event: unknown, sessionId: string | null): StreamItem =>
  ({ stream: 'runtime', seq: 1, at: 1, sessionId, event }) as unknown as StreamItem;
const agentItem = (event: unknown, sessionId: string | null = 's1'): StreamItem =>
  ({
    stream: 'agent',
    seq: 1,
    at: 1,
    sessionId,
    adapterId: 'a1',
    parentSessionId: null,
    turnId: 'turn_1',
    event,
  }) as unknown as StreamItem;

const EXTRACT_ITEMS: Record<ExtractCase, StreamItem> = {
  prompt: runtimeItem({ type: 'prompt.submitted', text: 'hello' }, 's1'),
  prompt_empty: runtimeItem({ type: 'prompt.submitted', text: '' }, 's1'),
  runtime_other: runtimeItem({ type: 'session.state', state: 'idle' }, 's1'),
  text_delta: agentItem({ type: 'text.delta', text: 'answer' }),
  text_empty: agentItem({ type: 'text.delta', text: '' }),
  thinking_delta: agentItem({ type: 'thinking.delta', text: 'plan' }),
  tool_call: agentItem({ type: 'tool.call', id: 't1', name: 'shell', title: 'Run', input: 'ls' }),
  tool_result: agentItem({ type: 'tool.result', id: 't1', name: 'shell', status: 'ok', result: 'done' }),
  diff: agentItem({ type: 'diff', path: 'a.ts', change: 'modified', unified: '+x' }),
  turn_completed: agentItem({ type: 'turn.completed', stopReason: 'end_turn', text: 'answer' }),
  error: agentItem({ type: 'error', message: 'boom', fatal: false }),
  compaction: agentItem({ type: 'compaction', status: 'completed' }),
  session_info: agentItem({ type: 'session.info', title: 'Title' }),
  info_empty: agentItem({ type: 'session.info', title: '' }),
  no_session: agentItem({ type: 'text.delta', text: 'lost' }, null),
};

const EXTRACT_EXPECTED: Record<ExtractCase, ExpectedExtract | null> = {
  prompt: { text: 'hello', role: 'user', blockType: 'text' },
  prompt_empty: null,
  runtime_other: null,
  text_delta: { text: 'answer', role: 'assistant', blockType: 'text' },
  text_empty: null,
  thinking_delta: { text: 'plan', role: 'assistant', blockType: 'thinking' },
  tool_call: { text: 'shell\nRun\nls', role: 'tool', blockType: 'tool_call' },
  tool_result: { text: 'shell\nok\ndone', role: 'tool', blockType: 'tool_result' },
  diff: { text: 'a.ts\nmodified\n+x', role: 'tool', blockType: 'diff' },
  turn_completed: { text: 'answer', role: 'assistant', blockType: 'text' },
  error: { text: 'boom', role: 'assistant', blockType: 'error' },
  compaction: { text: '[compaction: completed]', role: 'system', blockType: 'compaction' },
  session_info: { text: 'Title', role: 'session', blockType: 'session' },
  info_empty: null,
  no_session: null,
};

const EXCERPT_BODIES: Record<ExcerptCase, { body: string; terms: string[] }> = {
  start: { body: 'needle is right at the start of this body', terms: ['needle'] },
  middle: { body: `${'prefix '.repeat(20)}needle${' suffix'.repeat(20)}`, terms: ['needle'] },
  end: { body: `${'prefix '.repeat(30)}needle`, terms: ['needle'] },
  no_match: { body: `${'prefix '.repeat(30)}tail`, terms: ['needle'] },
  whitespace: { body: 'a   needle\tb\nc', terms: ['needle'] },
};

let lastExtract: ExtractCase | 'none' = 'none';
let lastExcerpt: ExcerptCase | 'none' = 'none';

export const checkExtraction = (id: ExtractCase) => {
  lastExtract = id;
};

export const checkExcerpt = (id: ExcerptCase) => {
  lastExcerpt = id;
};

export const extractionCasesMatch = () => {
  if (lastExtract === 'none') return true;
  const actual = extractIndexText(EXTRACT_ITEMS[lastExtract]);
  const expected = EXTRACT_EXPECTED[lastExtract];
  if (expected === null) return actual === null;
  if (actual === null) return false;
  return (
    actual.text === expected.text && actual.role === expected.role && actual.blockType === expected.blockType
  );
};

export const excerptInvariantsHold = () => {
  if (lastExcerpt === 'none') return true;
  const { body, terms } = EXCERPT_BODIES[lastExcerpt];
  const snippet = excerptAround(body, terms);
  if (snippet.length > 222) return false;
  if (snippet.includes('\n') || snippet.includes('\t')) return false;
  if (snippet.trim() !== snippet) return false;
  if (lastExcerpt === 'whitespace' && snippet !== 'a needle b c') return false;
  if (lastExcerpt === 'start' && !snippet.startsWith('needle')) return false;
  if (lastExcerpt !== 'no_match' && snippet.toLowerCase().indexOf('needle') < 0) return false;
  if (body.length > 160 && !snippet.includes('…')) return false;
  return true;
};

export const indexTextCasesHold = () => {
  if (lastExtract === 'none') return true;
  if (isDeltaStreamItem(EXTRACT_ITEMS.text_delta) !== true) return false;
  if (isDeltaStreamItem(EXTRACT_ITEMS.prompt) !== false) return false;
  if (stringifyValue('plain') !== 'plain') return false;
  if (stringifyValue(undefined) !== '') return false;
  if (stringifyValue(null) !== '') return false;
  if (stringifyValue({ a: 1 }) !== '{"a":1}') return false;
  return true;
};
