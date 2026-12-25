/**
 * The client-side **live fold**.
 *
 * `messages()` is authoritative: the server already ran core's projector and
 * handed back a settled transcript, so the browser never re-derives history.
 * This module only folds the events that arrive *while the user is watching* —
 * text deltas, tool status changes, attention settlements — onto a working copy
 * of that transcript.
 *
 * Two properties make it safe:
 *
 *   - it is **boundary-guarded**. The hook seeds a folder from `messages()` and
 *     records a `seq` watermark; events at or below the watermark were already
 *     folded into the seed and are dropped. Only strictly newer events apply, so
 *     a reconnect or a re-render cannot double-apply a delta.
 *   - a re-sync (`messages()` again, at every turn boundary) replaces the whole
 *     working copy, so any drift — a dropped `stream.lagged`, a rollback, a
 *     reconnect — is corrected at the next boundary rather than accumulating.
 *
 * It deliberately mirrors core's projector for the handful of event types a
 * transcript shows, because the browser may not import core (PLAN §5 boundary).
 * Event types core leaves out of the thread (`state`, `commands`, `raw`,
 * `quota`, `session.info`) are left out here too.
 */
import type { Block, Message, MessageRole, StreamItem } from '@dirijen/web-sdk';
import { getThreadEventFolders } from '@dirijen/web-sdk/client';

import { createFoldEvents } from './fold-events.ts';
import { type AnyBlock, anchorForm, cloneMessageShell, type Folder, type Where } from './fold-types.ts';
import { isSyntheticPromptText } from './synthetic-text.ts';

export type { Folder } from './fold-types.ts';

/**
 * Injectable clock/id defaults for the fold. Hosts and tests pass explicit
 * clocks so local echoes never depend on wall-clock time or global randomness.
 */
export interface FolderPorts {
  readonly now?: (() => number) | undefined;
  readonly nextId?: (() => string) | undefined;
}

export function createFolder(seed: readonly Message[], ports: FolderPorts = {}): Folder {
  // Clone lazily on first mutation so untouched seeded messages preserve referential
  // identity for `React.memo` and avoid full-transcript allocation on open.
  const messages: Message[] = seed.slice();
  /** turnId|agentId → index into `messages` for the currently-open author. */
  const open = new Map<string, number>();
  /** Where each core turn began, so `session.rolledBack` can cut immediately. */
  const turnStart = new Map<string, number>();
  for (const message of messages) {
    if (message.turnId !== undefined && !turnStart.has(message.turnId)) {
      turnStart.set(message.turnId, message.seq);
    }
  }
  let model: string | undefined;
  let dirty = new Set<number>();
  let dirtyBlocks = new WeakSet<object>();
  let localCounter = 0;

  function localTextOf(message: Message): string {
    let text = '';
    for (const block of message.blocks) {
      if (block.type === 'text') text += block.text;
    }
    return text;
  }

  /** Stable identity for a local bubble's attachments (ids, not order). */
  function attachmentFingerprint(list: Message['attachments']): string {
    if (list === undefined || list.length === 0) return '';
    return list
      .map((item) => `${item.id ?? ''}\u0000${item.name}\u0000${item.mediaType ?? ''}`)
      .sort()
      .join('\u0001');
  }

  /**
   * Drop the optimistic local echo the server's `prompt.submitted` /
   * `steer.sent` corresponds to — the authoritative bubble replaces it in
   * place at the tail, so the user sees one message, never a duplicate flash.
   *
   * Primary key is the echoed `clientRequestId`: server transforms change
   * the visible text (attachment-only prompts become `See attached.`,
   * session references gain a digest prefix, `session.beforePrompt` hooks
   * rewrite prose), so text equality alone duplicates those prompts. When
   * the event carries an id, ONLY that id reconciles — identical prompts
   * legitimately recur ("continue", sent twice) and a text guess could drop
   * the wrong bubble. Legacy events without an id fall back to trimmed-text
   * equality, a non-empty attachment fingerprint match, or the
   * attachment-only synthetic-text shape.
   */
  function removeLocalMatching(
    text: string,
    clientRequestId?: string,
    serverAttachments?: Message['attachments'],
  ): void {
    const serverFingerprint = attachmentFingerprint(serverAttachments);
    for (let i = 0; i < messages.length; i += 1) {
      const candidate = messages[i] as Message;
      if (!candidate.id.startsWith('local_')) continue;
      if (candidate.role !== 'user') continue;
      if (clientRequestId !== undefined) {
        if (candidate.clientRequestId !== clientRequestId) continue;
      } else {
        const localText = localTextOf(candidate);
        const textMatches = localText === text || localText.trim() === text.trim();
        const localFingerprint = attachmentFingerprint(candidate.attachments);
        const attachmentsMatch = serverFingerprint !== '' && localFingerprint === serverFingerprint;
        const syntheticMatches =
          isSyntheticPromptText(text) &&
          localText.trim() === '' &&
          (localFingerprint !== '' ||
            serverFingerprint !== '' ||
            (candidate.sessionMentions?.length ?? 0) > 0 ||
            (candidate.promptReferences?.length ?? 0) > 0 ||
            (candidate.coordinationTargets?.length ?? 0) > 0);
        if (!textMatches && !attachmentsMatch && !syntheticMatches) continue;
      }
      messages.splice(i, 1);
      // Indexes shifted: pending clone bookkeeping is no longer valid.
      // Clearing only costs a re-clone on next touch (correctness-safe).
      dirty = new Set<number>();
      dirtyBlocks = new WeakSet<object>();
      return;
    }
  }

  const authorKey = (turnId?: string, agentId?: string): string => `${turnId ?? ''}|${agentId ?? ''}`;

  function touchMessage(index: number): Message {
    const existing = messages[index] as Message;
    if (dirty.has(index)) return existing;
    const cloned = cloneMessageShell(existing);
    messages[index] = cloned;
    dirty.add(index);
    return cloned;
  }

  function touchBlockAt<T extends Block>(message: Message, blockIndex: number): T {
    const existing = message.blocks[blockIndex] as T;
    if (dirtyBlocks.has(existing)) return existing;
    const cloned = { ...existing };
    message.blocks[blockIndex] = cloned;
    dirtyBlocks.add(cloned);
    return cloned;
  }

  function push(where: Where, role: MessageRole): { index: number; message: Message } {
    const message: Message = {
      id: `msg_${where.seq}`,
      sessionId: where.sessionId,
      seq: where.seq,
      at: where.at,
      role,
      blocks: [],
    };
    if (where.turnId !== undefined) message.turnId = where.turnId;
    if (where.agentId !== undefined) message.agentId = where.agentId;
    const index = messages.length;
    messages.push(message);
    dirty.add(index);
    return { index, message };
  }

  /**
   * A message created by an event after our watermark is either new (make one)
   * or the continuation of a message our seed already contains — in which case
   * the seed's matching trailing assistant message for this turn/agent is adopted
   * so deltas extend it instead of spawning a duplicate.
   */
  function findAdoptable(where: Where): number | null {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const candidate = messages[index];
      if (candidate === undefined) continue;
      if (candidate.turnId !== where.turnId) break;
      if (candidate.role === 'user') break;
      if (candidate.role === 'assistant' && candidate.agentId === where.agentId) return index;
    }
    return null;
  }

  function assistantFor(where: Where): Message {
    const key = authorKey(where.turnId, where.agentId);
    const known = open.get(key);
    if (known !== undefined && messages[known] !== undefined) {
      return touchMessage(known);
    }
    const adopted = findAdoptable(where);
    if (adopted !== null) {
      open.set(key, adopted);
      return touchMessage(adopted);
    }
    const { index, message } = push(where, 'assistant');
    if (model !== undefined && where.agentId === undefined) message.model = model;
    open.set(key, index);
    return message;
  }

  function closeMain(turnId?: string): void {
    open.delete(authorKey(turnId, undefined));
  }

  function appendText(message: Message, kind: 'text' | 'thinking', text: string): void {
    const lastIndex = message.blocks.length - 1;
    const last = lastIndex >= 0 ? (message.blocks[lastIndex] as AnyBlock) : undefined;
    if (last !== undefined && last.type === kind && typeof last.text === 'string') {
      const target = touchBlockAt<Extract<Block, { type: 'text' | 'thinking' }>>(message, lastIndex);
      target.text += text;
      return;
    }
    const next: Block = kind === 'text' ? { type: 'text', text } : { type: 'thinking', text };
    dirtyBlocks.add(next);
    message.blocks.push(next);
  }

  function hasMeaningfulInput(value: unknown): boolean {
    if (value === undefined) return false;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return Object.keys(value).length > 0;
    }
    return true;
  }

  function findToolBlock(id: string): Extract<Block, { type: 'tool_call' }> | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const candidate = messages[index];
      if (candidate === undefined) continue;
      const blockIndex = candidate.blocks.findIndex((block) => block.type === 'tool_call' && block.id === id);
      if (blockIndex >= 0) {
        return touchBlockAt<Extract<Block, { type: 'tool_call' }>>(touchMessage(index), blockIndex);
      }
    }
    return undefined;
  }

  type CompactionBlock = Extract<Block, { type: 'compaction' }>;

  type OpenedCompaction = { message: Message; index: number; blockIndex: number; block: CompactionBlock };

  /**
   * The compaction still waiting for its outcome: the newest compaction block,
   * and only while it is `started`.
   *
   * Mirrors core's projector. Without the fold the live thread showed two
   * dividers per compaction ("Compacting context" then "Context compacted"), and
   * a compaction that failed left the "compacting" line standing above the error.
   */
  function openCompaction(): OpenedCompaction | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      const blocks = message?.blocks ?? [];
      for (let at = blocks.length - 1; at >= 0; at -= 1) {
        const block = blocks[at] as AnyBlock | undefined;
        if (block?.type !== 'compaction') continue;
        if (message === undefined || block.status !== 'started') return undefined;
        return { message, index, blockIndex: at, block: block as CompactionBlock };
      }
    }
    return undefined;
  }

  function findSubagentBlock(agentId: string): Extract<Block, { type: 'subagent' }> | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const candidate = messages[index];
      if (candidate === undefined) continue;
      const blockIndex = candidate.blocks.findIndex(
        (block) => block.type === 'subagent' && block.agentId === agentId,
      );
      if (blockIndex >= 0) {
        return touchBlockAt<Extract<Block, { type: 'subagent' }>>(touchMessage(index), blockIndex);
      }
    }
    return undefined;
  }

  function findTaskBlock(taskId: string): Extract<Block, { type: 'task' }> | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const candidate = messages[index];
      if (candidate === undefined) continue;
      const blockIndex = candidate.blocks.findIndex(
        (block) => block.type === 'task' && block.taskId === taskId,
      );
      if (blockIndex >= 0) {
        return touchBlockAt<Extract<Block, { type: 'task' }>>(touchMessage(index), blockIndex);
      }
    }
    return undefined;
  }

  function settleAttention(requestId: string, outcome: unknown): void {
    for (let index = 0; index < messages.length; index += 1) {
      const candidate = messages[index];
      if (candidate === undefined) continue;
      const hasMatch = candidate.blocks.some(
        (block) => block.type === 'attention' && block.requestId === requestId,
      );
      if (!hasMatch) continue;
      const updated = touchMessage(index);
      for (let bi = 0; bi < updated.blocks.length; bi += 1) {
        const block = updated.blocks[bi];
        if (block?.type === 'attention' && block.requestId === requestId) {
          const target = touchBlockAt<Extract<Block, { type: 'attention' }>>(updated, bi);
          if (outcome === undefined) delete target.outcome;
          else target.outcome = outcome as NonNullable<typeof block.outcome>;
        }
      }
    }
  }

  function mergeUsage(message: Message, usage: Record<string, unknown>): void {
    // Same partial-report rule as core and `patchUsage`: an absent field is
    // "not reported", never a reading of zero, so it must not erase a figure
    // an earlier report established on this block.
    const reported: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(usage)) {
      if (value !== undefined) reported[field] = value;
    }
    if (Object.keys(reported).length === 0) return;
    const lastIndex = message.blocks.length - 1;
    const last = lastIndex >= 0 ? (message.blocks[lastIndex] as AnyBlock) : undefined;
    if (last !== undefined && last.type === 'usage') {
      Object.assign(touchBlockAt<Extract<Block, { type: 'usage' }>>(message, lastIndex), reported);
      return;
    }
    const next = { type: 'usage', ...reported } as Block;
    dirtyBlocks.add(next);
    message.blocks.push(next);
  }

  const { applyRuntime, applyAgent } = createFoldEvents({
    messages,
    open,
    turnStart,
    clearDirty: () => dirty.clear(),
    setModel: (value) => {
      model = value;
    },
    authorKey,
    appendText,
    assistantFor,
    closeMain,
    findSubagentBlock,
    findTaskBlock,
    findToolBlock,
    hasMeaningfulInput,
    mergeUsage,
    openCompaction,
    push,
    removeLocalMatching,
    settleAttention,
    touchBlockAt,
    touchMessage,
  });
  function whereFor(item: StreamItem): Where {
    const agentId =
      item.stream === 'agent' && 'agentId' in item.event && typeof item.event.agentId === 'string'
        ? item.event.agentId
        : undefined;
    return {
      seq: item.seq,
      at: item.at,
      sessionId: item.sessionId ?? '',
      ...(item.stream === 'agent' && item.turnId !== undefined ? { turnId: item.turnId } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    };
  }

  const folderStates = new Map<string, unknown>();

  function applyBatchItems(items: readonly StreamItem[]): void {
    // No `messages()` call happens inside the loop, so the `dirty` set
    // survives the whole batch: `touchMessage` clones a touched message's
    // shell exactly once no matter how many items in the batch hit it.
    for (const item of items) {
      const where = whereFor(item);
      for (const folder of getThreadEventFolders()) {
        const current = folderStates.has(folder.id) ? folderStates.get(folder.id) : folder.initial;
        const nextState = folder.reduce(current, item);
        if (nextState !== undefined) folderStates.set(folder.id, nextState);
      }
      if (item.stream === 'plugin' || item.stream === 'pane') continue;
      if (item.stream === 'runtime') applyRuntime(item.event, where);
      else applyAgent(item.event, where);
    }
  }

  return {
    messages: () => {
      if (dirty.size > 0) {
        dirty = new Set<number>();
        dirtyBlocks = new WeakSet<object>();
      }
      return messages.slice();
    },
    folderState: (folderId: string) => folderStates.get(folderId),
    apply(item: StreamItem): void {
      applyBatchItems([item]);
    },
    applyBatch: applyBatchItems,
    appendLocalUserMessage(
      sessionId: string,
      text: string,
      attachments?: Message['attachments'],
      clientRequestId?: string,
      meta?: {
        readonly displayText?: string | undefined;
        readonly sessionMentions?: readonly NonNullable<Message['sessionMentions']>[number][] | undefined;
        readonly promptReferences?: readonly NonNullable<Message['promptReferences']>[number][] | undefined;
        readonly coordinationTargets?:
          | readonly NonNullable<Message['coordinationTargets']>[number][]
          | undefined;
        readonly syntheticText?: boolean | undefined;
      },
    ): string {
      let id: string;
      if (ports.nextId !== undefined) {
        id = ports.nextId();
      } else {
        localCounter += 1;
        id = `local_${localCounter}`;
      }
      let maxSeq = 0;
      for (const message of messages) {
        if (message.seq > maxSeq) maxSeq = message.seq;
      }
      const visibleText = meta?.displayText ?? text;
      const mentions = meta?.sessionMentions ?? [];
      const promptRefs = meta?.promptReferences ?? [];
      const targets = meta?.coordinationTargets ?? [];
      const message: Message = {
        id,
        sessionId,
        seq: maxSeq + 1,
        at: ports.now !== undefined ? ports.now() : Date.now(),
        role: 'user',
        blocks: [{ type: 'text', text: visibleText }],
        ...(attachments !== undefined && attachments.length > 0 ? { attachments: attachments.slice() } : {}),
        ...(mentions.length > 0 ? { sessionMentions: mentions.slice() } : {}),
        ...(promptRefs.length > 0 ? { promptReferences: promptRefs.slice() } : {}),
        ...(targets.length > 0 ? { coordinationTargets: targets.slice() } : {}),
        ...(meta?.syntheticText ? { syntheticText: true } : {}),
        ...(clientRequestId !== undefined && clientRequestId !== '' ? { clientRequestId } : {}),
      };
      messages.push(message);
      dirty.add(messages.length - 1);
      return id;
    },
    discardLocalMessage(id: string): boolean {
      const index = messages.findIndex((message) => message.id === id);
      if (index < 0) return false;
      messages.splice(index, 1);
      dirty = new Set<number>();
      dirtyBlocks = new WeakSet<object>();
      return true;
    },
  };
}

/**
 * Prepend harness-native `older` messages to the core transcript without
 * duplicating the overlap.
 *
 * The native page and the core log describe the same turns from two sources
 * (the harness's own transcript vs the projected event log), so a naive
 * concatenation shows the boundary prompt twice — the reported onboarding
 * bug, where the first prompt arrived via native history and again via the
 * core fold. Anchor on the core transcript's first user message: everything
 * in `older` from its matching user message onward is the same turn the core
 * log now carries, so only the genuinely older head is kept.
 *
 * The match is the LAST plausible one, corroborated where possible by the
 * assistant reply that follows it: the same prompt text legitimately recurs
 * in older history ("continue", sent twice), and anchoring on the first
 * match would silently drop every turn in between. Exact text (modulo
 * surrounding whitespace) wins; only when no exact match exists does a
 * prefix match count — the native copy carrying a trailing-newline or
 * attachment suffix the core log stripped — so a genuinely different,
 * merely similar prompt is never mistaken for the boundary.
 */
export function mergeOlderMessages(older: readonly Message[], core: readonly Message[]): Message[] {
  if (older.length === 0) return core.slice();
  const firstCoreUserIndex = core.findIndex((message) => message.role === 'user');
  if (firstCoreUserIndex < 0) return [...older, ...core];
  const anchorText = anchorForm(core[firstCoreUserIndex] as Message);
  if (anchorText === '') return [...older, ...core];
  const firstCoreAssistant = core
    .slice(firstCoreUserIndex + 1)
    .find((message) => message.role === 'assistant' && message.agentId === undefined);
  const corroboratingText =
    firstCoreAssistant === undefined ? undefined : anchorForm(firstCoreAssistant) || undefined;

  const userIndices: number[] = [];
  for (let index = 0; index < older.length; index += 1) {
    const message = older[index] as Message;
    if (message.role === 'user' && anchorForm(message) !== '') userIndices.push(index);
  }
  const equivalent = (text: string, target: string): boolean => {
    if (text === target) return true;
    if (!text.startsWith(target) && !target.startsWith(text)) return false;
    const longer = text.length >= target.length ? text : target;
    const shorterLen = Math.min(text.length, target.length);
    return longer.slice(shorterLen).startsWith('\n[') || shorterLen >= 24;
  };
  const exact = userIndices.filter((index) => anchorForm(older[index] as Message) === anchorText);
  const pool =
    exact.length > 0
      ? exact
      : userIndices.filter((index) => {
          const text = anchorForm(older[index] as Message);
          if (!text.startsWith(anchorText) && !anchorText.startsWith(text)) return false;
          const next = older[index + 1];
          if (corroboratingText !== undefined && next !== undefined) {
            return next.role === 'assistant' && anchorForm(next) === corroboratingText;
          }
          return equivalent(text, anchorText);
        });
  if (pool.length === 0) {
    // A newer native page can be a suffix of the core transcript (e.g. the
    // bounded server window dropped only the core head). It adds no older
    // history — returning older+core would duplicate every turn it overlaps.
    const coreUserTexts = core
      .filter((message) => message.role === 'user')
      .map(anchorForm)
      .filter((text) => text !== '');
    const overlapsCore = older.some((message) => {
      if (message.role !== 'user') return false;
      const text = anchorForm(message);
      return text !== '' && coreUserTexts.some((coreText) => equivalent(text, coreText));
    });
    return overlapsCore ? core.slice() : [...older, ...core];
  }

  // Latest corroborated candidate (its following assistant reply is the
  // core turn's reply); failing corroboration anywhere, the latest match —
  // the boundary turn is by construction the tail of the older page.
  let overlapAt = pool[pool.length - 1] as number;
  if (corroboratingText !== undefined) {
    for (let index = pool.length - 1; index >= 0; index -= 1) {
      const candidate = pool[index] as number;
      const next = older[candidate + 1];
      if (next?.role === 'assistant' && anchorForm(next) === corroboratingText) {
        overlapAt = candidate;
        break;
      }
    }
  }
  return [...older.slice(0, overlapAt), ...core];
}

/** The highest `seq` a transcript has folded, used as the live-fold watermark. */
export function maxMessageSeq(messages: readonly Message[]): number {
  let max = 0;
  for (const message of messages) if (message.seq > max) max = message.seq;
  return max;
}
