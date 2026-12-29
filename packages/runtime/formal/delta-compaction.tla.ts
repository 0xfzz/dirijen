/**
 * DIRECT — drives `compactDeltaRuns` from `../src/store/delta-compaction.ts`,
 * interleaving appends with repeated compaction passes over the same log, as
 * retention does while a turn is still streaming.
 *
 * State: the compacted log and an uncompacted shadow of the same appends.
 * Bounds: four appends; text or thinking delta, or a tool call; two sub-agents;
 * merged text capped at 2 characters.
 * Oracle: per block, the text a reader sees equals the text that was streamed;
 * surviving `seq` values keep their order; merges respect the cap.
 * Exclusions: SQL persistence, trimming, session/turn/adapter boundaries
 * (covered by `test/store-retention.property.test.ts`).
 */
import type { StreamItem } from '@dirijen/protocol';
import { compactDeltaRuns } from '../src/store/delta-compaction.ts';

type Kind = 'text.delta' | 'thinking.delta' | 'tool.call';
type Text = 'a' | 'b';
type Agent = 'one' | 'two';

const MAX_CHARS = 2;

let log: StreamItem[] = [];
let raw: StreamItem[] = [];

export const append = (kind: Kind, text: Text, agentId: Agent) => {
  if (raw.length >= 4) return;
  const item: StreamItem = {
    stream: 'agent',
    seq: raw.length + 1,
    at: 0,
    sessionId: 's',
    adapterId: 'synthetic',
    parentSessionId: null,
    event: kind === 'tool.call' ? { type: kind, id: 't', name: 'read' } : { type: kind, text, agentId },
  };
  raw = [...raw, item];
  log = [...log, item];
};

export const compact = () => {
  const runs = compactDeltaRuns(log, MAX_CHARS);
  const absorbed = runs.flatMap((run) => run.absorbed);
  log = log
    .filter((item) => !absorbed.includes(item.seq))
    .map((item) => runs.find((run) => run.item.seq === item.seq)?.item ?? item);
};

/** What a projection shows: adjacent deltas of one kind and agent form a block. */
function blocks(items: readonly StreamItem[]): string {
  let shown = '';
  let open = '';
  for (const { event } of items) {
    if (event.type === 'text.delta' || event.type === 'thinking.delta') {
      const block = `${event.type}:${(event as { agentId?: string }).agentId}`;
      if (block !== open) shown += `|${block}=`;
      shown += event.text;
      open = block;
    } else {
      shown += '|tool';
      open = '';
    }
  }
  return shown;
}

export const readersSeeTheStreamedText = () => blocks(log) === blocks(raw);

export const survivorsKeepTheirOrder = () =>
  log.every((item, index) => index === 0 || (log[index - 1] as StreamItem).seq < item.seq);

export const mergesRespectTheCap = () =>
  log.every(
    ({ event }) => event.type === 'tool.call' || (event as { text: string }).text.length <= MAX_CHARS,
  );
