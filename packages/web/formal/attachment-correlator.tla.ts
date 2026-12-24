/**
 * DIRECT — exercises `packages/web/src/server/state/attachment-correlator.ts`
 * (`attachmentMapsOf`, `isAttachmentReferencedInMeta`,
 * `savePromptAttachmentRecord`, `bindPendingPromptAttachments`).
 *
 * State: `lastCase` selects one of 13 correlation scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed attachments/mentions/references/targets, sessions `s1|s2`,
 * sequences 1..6, at most two pending turns.
 * Properties: empty saves are rejected unless synthetic text/attachments/
 * mentions/refs/targets survive normalization; invalid mentions/refs/targets
 * are dropped; duplicate seq keys do not overwrite an existing record; records
 * are isolated per session/seq; pending prompt bindings match only unbound
 * entries with `seq > afterSeq` and equal submitted text, consume the first
 * match, and return an existing meta binding without rebinding; attachment
 * references are detected across prompt and turn maps; map enumeration returns
 * only present carriers.
 * Exclusions: client React state updates, SSE/message projection, JSON/log
 * encoding, attachment persistence.
 */
import type {
  MessageAttachment,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
} from '@dirijen/web-sdk';
import {
  type AttachmentCarrierMeta,
  attachmentMapsOf,
  bindPendingPromptAttachments,
  isAttachmentReferencedInMeta,
  type PendingTurnEntry,
  type StoredTurnAttachmentRecord,
  savePromptAttachmentRecord,
} from '../src/server/state/attachment-correlator.ts';

const attachment = (id: string): MessageAttachment => ({ id }) as unknown as MessageAttachment;
const mention = (sessionId: string): MessageSessionMention =>
  ({ sessionId, name: `s-${sessionId}`, id: '' }) as unknown as MessageSessionMention;
const reference = (id: string, name: string): MessagePromptReference =>
  ({ id, name, kind: 'session' }) as unknown as MessagePromptReference;
const target = (referenceId: string, label: string, name: string): MessageCoordinationTarget =>
  ({ referenceId, label, name }) as unknown as MessageCoordinationTarget;

type Meta = Map<string, AttachmentCarrierMeta>;

const recordOf = (meta: Meta, sessionId: string, seq: string): StoredTurnAttachmentRecord | undefined =>
  meta.get(sessionId)?.promptAttachments?.[seq];

type CaseId =
  | 'save_empty_rejected'
  | 'save_synthetic_only'
  | 'save_filters_mentions'
  | 'save_filters_refs'
  | 'save_filters_targets'
  | 'save_dedupes_seq'
  | 'save_isolates_sessions_seqs'
  | 'bind_matches_only_seq_gt'
  | 'bind_first_unbound_match'
  | 'bind_existing_meta'
  | 'referenced_across_maps'
  | 'maps_present_only'
  | 'bind_empty_queue';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'save_empty_rejected') {
    const meta: Meta = new Map();
    const a = savePromptAttachmentRecord(meta, 's1', 1, []);
    const b = savePromptAttachmentRecord(meta, 's1', 2, [], true);
    const c = savePromptAttachmentRecord(meta, 's1', 3, [attachment('a1')]);
    return !a && b && c && meta.size === 1 && recordOf(meta, 's1', '3')?.attachments.length === 1;
  }
  if (id === 'save_synthetic_only') {
    const meta: Meta = new Map();
    const ok = savePromptAttachmentRecord(meta, 's1', 1, [], true);
    const rec = recordOf(meta, 's1', '1');
    return ok && rec?.syntheticText === true && rec.attachments.length === 0;
  }
  if (id === 'save_filters_mentions') {
    const meta: Meta = new Map();
    const rejected = savePromptAttachmentRecord(meta, 's1', 1, [attachment('a1')], false, [mention('')]);
    const accepted = savePromptAttachmentRecord(meta, 's1', 2, [attachment('a2')], false, [
      mention(''),
      mention('s2'),
    ]);
    return (
      rejected &&
      accepted &&
      recordOf(meta, 's1', '2')?.sessionMentions?.length === 1 &&
      recordOf(meta, 's1', '2')?.sessionMentions?.[0]?.sessionId === 's2'
    );
  }
  if (id === 'save_filters_refs') {
    const meta: Meta = new Map();
    const ok = savePromptAttachmentRecord(
      meta,
      's1',
      1,
      [],
      false,
      [],
      [reference('', 'bad'), reference('r1', ''), reference('r2', 'Good')],
    );
    return (
      ok &&
      recordOf(meta, 's1', '1')
        ?.promptReferences?.map((r) => r.id)
        .join(',') === 'r2'
    );
  }
  if (id === 'save_filters_targets') {
    const meta: Meta = new Map();
    const ok = savePromptAttachmentRecord(
      meta,
      's1',
      1,
      [],
      false,
      [],
      [],
      [target('', 'l', 'n'), target('r1', '', 'n'), target('r2', 'l', ''), target('r3', 'L', 'N')],
    );
    return (
      ok &&
      recordOf(meta, 's1', '1')
        ?.coordinationTargets?.map((t) => t.referenceId)
        .join(',') === 'r3'
    );
  }
  if (id === 'save_dedupes_seq') {
    const meta: Meta = new Map();
    const first = savePromptAttachmentRecord(meta, 's1', 1, [attachment('a1')]);
    const second = savePromptAttachmentRecord(meta, 's1', 1, [attachment('a2')]);
    return first && !second && recordOf(meta, 's1', '1')?.attachments[0]?.id === 'a1';
  }
  if (id === 'save_isolates_sessions_seqs') {
    const meta: Meta = new Map();
    savePromptAttachmentRecord(meta, 's1', 1, [attachment('a1')]);
    savePromptAttachmentRecord(meta, 's1', 2, [attachment('a2')]);
    savePromptAttachmentRecord(meta, 's2', 1, [attachment('a3')]);
    return (
      meta.size === 2 &&
      recordOf(meta, 's1', '1')?.attachments[0]?.id === 'a1' &&
      recordOf(meta, 's1', '2')?.attachments[0]?.id === 'a2' &&
      recordOf(meta, 's2', '1')?.attachments[0]?.id === 'a3'
    );
  }
  if (id === 'bind_matches_only_seq_gt') {
    const meta: Meta = new Map();
    const pending: Map<string, PendingTurnEntry[]> = new Map([
      ['s1', [{ afterSeq: 5, text: 'hello', attachments: [attachment('a1')], bound: false }]],
    ]);
    const early = bindPendingPromptAttachments(meta, pending, 's1', 4, 'hello');
    const wrongText = bindPendingPromptAttachments(meta, pending, 's1', 6, 'nope');
    const matched = bindPendingPromptAttachments(meta, pending, 's1', 6, 'hello');
    const again = bindPendingPromptAttachments(meta, pending, 's1', 6, 'hello');
    return (
      !early.changed &&
      !wrongText.changed &&
      matched.changed &&
      matched.bound?.attachments[0]?.id === 'a1' &&
      !again.changed &&
      (pending.get('s1')?.length ?? 0) === 0 &&
      meta.get('s1')?.promptAttachments?.['6']?.attachments[0]?.id === 'a1'
    );
  }
  if (id === 'bind_first_unbound_match') {
    const meta: Meta = new Map();
    const queue: PendingTurnEntry[] = [
      { afterSeq: 5, text: 'hello', attachments: [attachment('late')], bound: false },
      { afterSeq: 1, text: 'hello', attachments: [attachment('first')], bound: false },
      { afterSeq: 1, text: 'hello', attachments: [attachment('second')], bound: false },
    ];
    const pending: Map<string, PendingTurnEntry[]> = new Map([['s1', queue]]);
    const result = bindPendingPromptAttachments(meta, pending, 's1', 3, 'hello');
    return (
      result.changed &&
      result.bound?.attachments[0]?.id === 'first' &&
      queue.length === 2 &&
      queue.some((entry) => entry.attachments[0]?.id === 'late' && !entry.bound) &&
      queue.some((entry) => entry.attachments[0]?.id === 'second' && !entry.bound)
    );
  }
  if (id === 'bind_existing_meta') {
    const meta: Meta = new Map();
    savePromptAttachmentRecord(meta, 's1', 6, [attachment('existing')]);
    const pending: Map<string, PendingTurnEntry[]> = new Map([
      ['s1', [{ afterSeq: 1, text: 'hello', attachments: [attachment('pending')], bound: false }]],
    ]);
    const result = bindPendingPromptAttachments(meta, pending, 's1', 6, 'hello');
    return (
      !result.changed &&
      result.bound?.attachments[0]?.id === 'existing' &&
      (pending.get('s1')?.length ?? 0) === 1 &&
      pending.get('s1')?.[0]?.bound === false
    );
  }
  if (id === 'referenced_across_maps') {
    const meta: Meta = new Map();
    savePromptAttachmentRecord(meta, 's1', 1, [attachment('prompt-a')]);
    const s1Meta = meta.get('s1');
    if (s1Meta === undefined) return false;
    const entries: AttachmentCarrierMeta[] = [
      { turnAttachments: { 2: { attachments: [attachment('turn-a')] } } },
      s1Meta,
    ];
    return (
      isAttachmentReferencedInMeta(entries, 'prompt-a') &&
      isAttachmentReferencedInMeta(entries, 'turn-a') &&
      !isAttachmentReferencedInMeta(entries, 'missing')
    );
  }
  if (id === 'maps_present_only') {
    const both: AttachmentCarrierMeta = {
      promptAttachments: {},
      turnAttachments: {},
    };
    const promptOnly: AttachmentCarrierMeta = { promptAttachments: {} };
    const none: AttachmentCarrierMeta = {};
    return (
      attachmentMapsOf(both).length === 2 &&
      attachmentMapsOf(promptOnly).length === 1 &&
      attachmentMapsOf(none).length === 0
    );
  }
  const meta: Meta = new Map();
  const pending: Map<string, PendingTurnEntry[]> = new Map();
  const result = bindPendingPromptAttachments(meta, pending, 's1', 2, 'hello');
  return !result.changed && result.bound === undefined && meta.size === 0;
};

export const checkAttachmentCorrelatorCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const attachmentCorrelatorCasesHold = () => lastCase === 'none' || caseHolds;
