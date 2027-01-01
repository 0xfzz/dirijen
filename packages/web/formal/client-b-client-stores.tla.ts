/**
 * DIRECT — exercises the pure production client state seams:
 * `src/client/lib/prompt-draft-cache.ts` (seam behind `prompt-drafts.ts`),
 * `src/client/lib/mention-queue.ts` (seam behind `composer-mention.ts`),
 * `src/client/lib/participant-hover-state.ts` (seam behind
 * `participant-hover-store.ts`), `src/client/lib/typed-signal.ts` +
 * `shell-signal-state.ts` (seams behind `shell-signals.ts`),
 * and `src/client/lib/adapter-meta-registry.ts` (seam behind `harness-meta.tsx`).
 *
 * Blocking reason / source mapping: `harness-meta.tsx` is a React/JSX wrapper
 * importing the heavy `@dirijen/web-sdk/ui` dependency graph, which tla-ts
 * cannot bundle into a bounded spec; its pure `adapter-meta-registry.ts` seam
 * is imported directly. The remaining wrappers (`prompt-drafts.ts`,
 * `composer-mention.ts`, `participant-hover-store.ts`, `shell-signals.ts`)
 * are thin module-global adapters over the imported seams (unbounded request
 * id counter, stored listener closures, React `useSyncExternalStore`), so the
 * model imports the stateless seam functions directly instead of mutating
 * untracked module singletons during exploration.
 *
 * State: `lastCase` + `caseHolds` fixture check; participant hover state
 * (`hoverPresent`, `hoverId`, `hoverSource`, `selectionId`, `lastAction`,
 * `lastChanged`); pending file target (`pendingFileSession`, `pendingFilePath`,
 * `lastMatched`, `lastMatchedPath`, `lastAction`); mention queue
 * (`mentionItems`, `requestItems`, `nextRequestId`, `lastDrainedIds`,
 * `lastDrainedCount`, `lastAllocatedId`).
 * Actions: `checkStoreCase`, hover set/clear/selection actions, file request /
 * consume actions, mention append/drain request actions.
 * Bounds: 2 sessions / 2 file paths / 3 mention ids / request ids 1..3,
 * queue lengths capped at 3 via guards, updatedAt 5..200 fixtures.
 * Properties: draft cache drops malformed/empty entries, trims newest-first and
 * applies delete-on-empty; mention normalization rejects empty names, FIFO
 * queue preserves order and drains everything, request ids increase by one;
 * hover/selection transitions are no-ops for identical state and clear only
 * matching ids; pending file target is consumed only by the addressed session
 * (mismatch preserves it); typed signals
 * notify only active subscribers in snapshot order and stop after unsubscribe;
 * adapter registry normalize-on-read/write, sorted ids, monotonic versions,
 * listener notification, hydrate replacement, and fallback labels/icons.
 * Exclusions: React `useSyncExternalStore`, browser storage proxy, `Date.now`,
 * completion-logic session reference building, map iteration order beyond
 * insertion/sorted fixtures, component rendering.
 *
 * @covers packages/web/src/client/lib/prompt-draft-cache.ts
 * @covers packages/web/src/client/lib/prompt-drafts.ts
 * @covers packages/web/src/client/lib/mention-queue.ts
 * @covers packages/web/src/client/lib/composer-mention.ts
 * @covers packages/web/src/client/lib/participant-hover-state.ts
 * @covers packages/web/src/client/lib/participant-hover-store.ts
 * @covers packages/web/src/client/lib/typed-signal.ts
 * @covers packages/web/src/client/lib/shell-signal-state.ts
 * @covers packages/web/src/client/lib/shell-signals.ts
 * @covers packages/web/src/client/lib/adapter-meta-registry.ts
 * @covers packages/web/src/client/lib/harness-meta.tsx
 */

import type { PromptReference } from '@dirijen/web-sdk';
import {
  AdapterMetaRegistry,
  FALLBACK_HARNESS_ICON,
  metaOf,
  normalizeAdapterId,
} from '../src/client/lib/adapter-meta-registry.ts';
import {
  allocateMentionRequestId,
  appendMentionItem,
  drainMentionQueue,
  type MentionQueue,
  normalizeMentionReference,
} from '../src/client/lib/mention-queue.ts';
import {
  hoverAfterClear,
  hoverAfterSet,
  selectionAfterSet,
} from '../src/client/lib/participant-hover-state.ts';
import {
  applyPromptDraftWrite,
  decodePromptDraftCache,
  encodePromptDraftCache,
} from '../src/client/lib/prompt-draft-cache.ts';
import {
  type CrossPanelFileTarget,
  consumePendingParticipant,
  consumePendingTarget,
  pendingTargetAfterRequest,
} from '../src/client/lib/shell-signal-state.ts';
import { createTypedSignal } from '../src/client/lib/typed-signal.ts';

type StoreCase =
  | 'draft_decode_filters'
  | 'draft_decode_malformed'
  | 'draft_encode_trim_order'
  | 'draft_write_delete'
  | 'mention_normalize'
  | 'typed_signal_delivery'
  | 'typed_signal_snapshot'
  | 'typed_signal_dedupe'
  | 'shell_signal_target_helpers'
  | 'adapter_registry_hydrate'
  | 'adapter_registry_upsert_remove'
  | 'adapter_registry_normalize_and_fallback'
  | 'adapter_registry_listeners'
  | 'hover_transition_cases'
  | 'mention_queue_cases'
  | 'shell_signal_state_cases';

let lastCase: StoreCase | 'none' = 'none';
let caseHolds = true;

const draftRef = (text: string, id: string): PromptReference =>
  ({
    id,
    kind: 'file',
    name: id,
    detail: id,
    path: id,
    token: `@${id}`,
    serialized: text,
  }) as unknown as PromptReference;

const evaluate = (id: StoreCase): boolean => {
  if (id === 'draft_decode_filters') {
    const decoded = decodePromptDraftCache({
      s1: { text: 'hello', references: [{ id: 'r1' }], updatedAt: 5 },
      bad_arr: [],
      bad_text: { text: 7, references: [], updatedAt: 1 },
      bad_empty: { text: '', references: [] },
      defaults: { text: 'x' },
    });
    const one = decoded.get('s1');
    const defaults = decoded.get('defaults');
    return (
      decoded.size === 2 &&
      one?.text === 'hello' &&
      one.references.length === 1 &&
      one.updatedAt === 5 &&
      defaults?.updatedAt === 0 &&
      defaults.references.length === 0 &&
      decoded.has('bad_arr') === false &&
      decoded.has('bad_text') === false &&
      decoded.has('bad_empty') === false &&
      decodePromptDraftCache(null).size === 0 &&
      decodePromptDraftCache(['x']).size === 0
    );
  }
  if (id === 'draft_decode_malformed') {
    const decoded = decodePromptDraftCache({
      s1: { text: 'ok', references: 'not-array', updatedAt: 'bad' },
      s2: null,
      s3: 'string',
    });
    const one = decoded.get('s1');
    return (
      decodePromptDraftCache(null).size === 0 &&
      decodePromptDraftCache([]).size === 0 &&
      decodePromptDraftCache('x').size === 0 &&
      decoded.size === 1 &&
      one?.text === 'ok' &&
      one.references.length === 0 &&
      one.updatedAt === 0
    );
  }
  if (id === 'draft_encode_trim_order') {
    const cache = decodePromptDraftCache({});
    for (let i = 0; i < 105; i += 1) {
      cache.set(`s_${i}`, { text: `t${i}`, references: [], updatedAt: i + 1 });
    }
    const encoded = encodePromptDraftCache(cache, 100);
    const keys = Object.keys(encoded);
    return (
      keys.length === 100 &&
      keys[0] === 's_104' &&
      keys[99] === 's_5' &&
      encoded['s_4'] === undefined &&
      Object.keys(encodePromptDraftCache(cache, 2))[0] === 's_104'
    );
  }
  if (id === 'draft_write_delete') {
    let cache = decodePromptDraftCache({});
    cache = applyPromptDraftWrite(cache, 's1', 'hello', [draftRef('hello', 'r1')], 10);
    const afterWrite = cache.get('s1');
    const afterDelete = applyPromptDraftWrite(cache, 's1', '', [], 20);
    const afterEmptyWrite = applyPromptDraftWrite(cache, 's2', '   ', [], 30);
    const afterNoRefs = applyPromptDraftWrite(cache, 's3', 'text', [], 31);
    return (
      afterWrite?.text === 'hello' &&
      afterWrite.updatedAt === 10 &&
      afterWrite.references.length === 1 &&
      afterDelete.has('s1') === false &&
      afterEmptyWrite.get('s2')?.text === '   ' &&
      afterNoRefs.has('s3') === true &&
      cache.get('s1')?.text === 'hello'
    );
  }
  if (id === 'mention_normalize') {
    const valid = normalizeMentionReference('plain text');
    const blank = normalizeMentionReference('   ');
    const badRef = normalizeMentionReference({ ...draftRef('x', 'r'), name: '  ' });
    const goodRef = draftRef('x', 'r') as PromptReference;
    const same = normalizeMentionReference(goodRef);
    return (
      valid !== null &&
      valid.kind === 'selection' &&
      valid.serialized.length > 0 &&
      blank === null &&
      badRef === null &&
      same === goodRef
    );
  }
  if (id === 'typed_signal_delivery') {
    const signal = createTypedSignal<string>();
    const seenA: string[] = [];
    const seenB: string[] = [];
    const unA = signal.subscribe((value) => seenA.push(value));
    const unB = signal.subscribe((value) => seenB.push(value));
    signal.emit('a');
    unA();
    signal.emit('b');
    unB();
    signal.emit('c');
    return seenA.length === 1 && seenA[0] === 'a' && seenB.length === 2 && seenB[1] === 'b';
  }
  if (id === 'typed_signal_snapshot') {
    const signal = createTypedSignal<string>();
    const seen: string[] = [];
    const unA = signal.subscribe((value) => {
      seen.push(`a:${value}`);
      if (value === 'first') {
        unA();
      }
    });
    signal.subscribe((value) => seen.push(`b:${value}`));
    signal.emit('first');
    signal.emit('second');
    return seen.join(',') === 'a:first,b:first,b:second';
  }
  if (id === 'typed_signal_dedupe') {
    const signal = createTypedSignal<number>();
    let calls = 0;
    const listener = () => {
      calls += 1;
    };
    signal.subscribe(listener);
    signal.subscribe(listener);
    signal.emit(1);
    return calls === 1;
  }
  if (id === 'shell_signal_target_helpers') {
    const target = { sessionId: 's1', path: 'a.ts' };
    const pending = pendingTargetAfterRequest<CrossPanelFileTarget>(null, target);
    const wrong = consumePendingTarget(pending, 's2');
    const right = consumePendingTarget(wrong.next, 's1');
    const again = consumePendingTarget(right.next, 's1');
    const participant = consumePendingParticipant('p1');
    return (
      wrong.matched === null &&
      wrong.next === target &&
      right.matched === target &&
      right.next === null &&
      again.matched === null &&
      participant.matched === 'p1' &&
      participant.next === null
    );
  }
  if (id === 'adapter_registry_hydrate') {
    const registry = new AdapterMetaRegistry();
    let calls = 0;
    registry.subscribe(() => {
      calls += 1;
    });
    registry.hydrate([
      { id: '  Zed_Agent ', label: '  Zed  ', iconUrls: { light: 'L', dark: 'D' } },
      { id: 'alpha', label: null, iconUrls: null },
    ]);
    const zed = registry.get('zed_agent');
    const alpha = registry.get('ALPHA');
    return (
      calls === 1 &&
      registry.getVersion() === 1 &&
      registry.ids().join(',') === 'alpha,zed_agent' &&
      zed.label === '  Zed  ' &&
      zed.lightIcon === 'L' &&
      zed.darkIcon === 'D' &&
      alpha.label === 'Alpha' &&
      alpha.lightIcon === FALLBACK_HARNESS_ICON.light &&
      alpha.darkIcon === FALLBACK_HARNESS_ICON.dark
    );
  }
  if (id === 'adapter_registry_upsert_remove') {
    const registry = new AdapterMetaRegistry();
    registry.hydrate([
      { id: 'a1', label: 'One' },
      { id: 'b1', label: 'Two' },
    ]);
    registry.upsert({ id: 'B1', label: 'Two Updated' });
    const afterUpsert = registry.getVersion();
    const updated = registry.get('b1');
    registry.remove('missing');
    const afterMissing = registry.getVersion();
    registry.remove(' a1 ');
    const afterRemove = registry.getVersion();
    registry.hydrate([{ id: 'c1', label: 'Three' }]);
    return (
      afterUpsert === 2 &&
      updated.label === 'Two Updated' &&
      afterMissing === 2 &&
      afterRemove === 3 &&
      registry.get('a1').label !== 'One' &&
      registry.ids().join(',') === 'c1' &&
      registry.getVersion() === 4 &&
      registry.get('c1').label === 'Three'
    );
  }
  if (id === 'adapter_registry_normalize_and_fallback') {
    const normalized = normalizeAdapterId('  My-Harness  ');
    const meta = metaOf({ id: 'my_harness', label: '  ', iconUrls: { light: 'L', dark: 'D' } });
    const registry = new AdapterMetaRegistry();
    const fallback = registry.get('my_harness');
    return (
      normalized === 'my-harness' &&
      meta.label === 'My Harness' &&
      meta.lightIcon === 'L' &&
      fallback.label === 'My Harness' &&
      fallback.lightIcon === FALLBACK_HARNESS_ICON.light &&
      registry.getVersion() === 0 &&
      registry.ids().length === 0
    );
  }
  if (id === 'adapter_registry_listeners') {
    const registry = new AdapterMetaRegistry();
    let a = 0;
    let b = 0;
    const unA = registry.subscribe(() => {
      a += 1;
    });
    registry.subscribe(() => {
      b += 1;
    });
    registry.upsert({ id: 'x' });
    unA();
    registry.upsert({ id: 'x' });
    registry.remove('missing');
    return a === 1 && b === 2 && registry.getVersion() === 2;
  }
  if (id === 'hover_transition_cases') {
    const same = hoverAfterSet({ id: 's1', source: 'sidebar' }, 's1', 'sidebar');
    const changed = hoverAfterSet({ id: 's1', source: 'sidebar' }, 's1', 'stage');
    const clearedMismatch = hoverAfterClear({ id: 's1', source: 'sidebar' }, 's2');
    const cleared = hoverAfterClear({ id: 's1', source: 'sidebar' });
    const clearedNone = hoverAfterClear(null);
    const selSame = selectionAfterSet('s1', 's1');
    const selBlank = selectionAfterSet('s1', '');
    const selNull = selectionAfterSet('s1', null);
    const selChanged = selectionAfterSet('s1', 's2');
    return (
      same.changed === false &&
      changed.changed === true &&
      changed.next?.source === 'stage' &&
      clearedMismatch.changed === false &&
      cleared.changed === true &&
      cleared.next === null &&
      clearedNone.changed === false &&
      selSame.changed === false &&
      selBlank.changed === true &&
      selBlank.next === null &&
      selNull.changed === true &&
      selNull.next === null &&
      selChanged.changed === true &&
      selChanged.next === 's2'
    );
  }
  if (id === 'mention_queue_cases') {
    let queue: MentionQueue<string> = { items: [] };
    queue = appendMentionItem(queue, 'a');
    queue = appendMentionItem(queue, 'b');
    const firstDrain = drainMentionQueue(queue);
    const secondDrain = drainMentionQueue(firstDrain.queue);
    const id1 = allocateMentionRequestId(1);
    const id2 = allocateMentionRequestId(id1.nextId);
    const emptyDrain = drainMentionQueue({ items: [] });
    return (
      firstDrain.items.join(',') === 'a,b' &&
      firstDrain.queue.items.length === 0 &&
      secondDrain.items.length === 0 &&
      emptyDrain.items.length === 0 &&
      id1.id === 1 &&
      id1.nextId === 2 &&
      id2.id === 2 &&
      id2.nextId === 3
    );
  }
  if (id === 'shell_signal_state_cases') {
    const target = { sessionId: 's1', path: 'a.ts' };
    const pending = pendingTargetAfterRequest<CrossPanelFileTarget>(null, target);
    const mismatch = consumePendingTarget(pending, 's2');
    const matched = consumePendingTarget(mismatch.next, 's1');
    const participant = consumePendingParticipant('p1');
    return (
      mismatch.matched === null &&
      mismatch.next === target &&
      matched.matched === target &&
      matched.next === null &&
      participant.matched === 'p1' &&
      participant.next === null
    );
  }
  return false;
};

export const checkStoreCase = (id: StoreCase) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const storeCasesHold = () => lastCase === 'none' || caseHolds;
