/**
 * Run-scoped coordination store: one read-only snapshot per active origin
 * session, folded incrementally from coordination plugin SSE frames with a
 * coalesced snapshot refresh for materialized fields.
 */

import { errorMessage } from '@dirijen/protocol';
import { channelAddress, channelSlug, isChannelAddress, type PluginStreamItem } from '@dirijen/web-sdk';
import type {
  CoordCapsDto,
  CoordChannelSummaryDto,
  CoordIntegrateResultDto,
  CoordinationApi,
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
  CoordWorkspaceDiffDto,
} from '@dirijen/web-sdk/client';

export const MAX_COORDINATION_EVENTS = 500;
export const MAX_LOADED_EVENTS = 1_000;
export const COORD_REFRESH_DEBOUNCE_MS = 200;

export interface CoordinationRunState {
  readonly sessionId: string;
  readonly rootId: string | null;
  readonly run: CoordRunDto | null;
  readonly selfParticipant: CoordParticipantDto | null;
  readonly caps?: CoordCapsDto | undefined;
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly stateEntries: readonly CoordStateEntryDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly headSeq: number;
  readonly truncated: boolean;
  readonly pendingAnswerCount: number;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly hasLoaded: boolean;
  readonly error: string | null;
}

export type CoordinationRunClient = Pick<
  CoordinationApi,
  | 'coordinationRun'
  | 'replyCoordinationMessage'
  | 'sendCoordinationMessage'
  | 'cancelCoordinationParticipant'
  | 'integrateCoordinationParticipant'
  | 'coordinationJournal'
> &
  Partial<
    Pick<
      CoordinationApi,
      | 'getCoordinationRun'
      | 'closeCoordinationRun'
      | 'coordinationStatePut'
      | 'coordinationStateDelete'
      | 'coordinationParticipantDiff'
    >
  >;

export function createInitialCoordinationRunState(
  sessionId: string,
  opts: { readonly loading?: boolean } = {},
): CoordinationRunState {
  return {
    sessionId,
    rootId: null,
    run: null,
    selfParticipant: null,
    participants: [],
    messages: [],
    stateEntries: [],
    events: [],
    headSeq: 0,
    truncated: false,
    pendingAnswerCount: 0,
    loading: opts.loading ?? false,
    refreshing: false,
    hasLoaded: false,
    error: null,
  };
}

function countPendingAnswers(messages: readonly CoordMessageDto[]): number {
  return messages.filter(
    (message) =>
      (message.kind === 'question' || message.kind === 'escalation') &&
      (message.status === 'pending' || message.status === 'delivered'),
  ).length;
}

function sortEvents(events: readonly CoordJournalEventDto[]): CoordJournalEventDto[] {
  const bySeq = new Map<number, CoordJournalEventDto>();
  for (const event of events) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function mergeEvents(
  current: readonly CoordJournalEventDto[],
  incoming: readonly CoordJournalEventDto[],
  limit = MAX_LOADED_EVENTS,
): { events: CoordJournalEventDto[]; dropped: boolean } {
  const merged = sortEvents([...current, ...incoming]);
  if (merged.length <= limit) return { events: merged, dropped: false };
  return { events: merged.slice(merged.length - limit), dropped: true };
}

export function applyCoordinationRunSnapshot(
  state: CoordinationRunState,
  snapshot: CoordinationRunSnapshot,
): CoordinationRunState {
  if (snapshot.rootId === null) {
    return {
      ...state,
      rootId: null,
      run: null,
      selfParticipant: null,
      participants: [],
      messages: [],
      stateEntries: [],
      events: [],
      headSeq: snapshot.headSeq,
      truncated: snapshot.truncated,
      pendingAnswerCount: 0,
      loading: false,
      refreshing: false,
      hasLoaded: true,
      error: null,
    };
  }
  const sameRoot = state.rootId === snapshot.rootId;
  const events = sortEvents(snapshot.events);
  const merged =
    sameRoot && state.events.length > 0
      ? mergeEvents(state.events, events, MAX_LOADED_EVENTS)
      : { events, dropped: snapshot.truncated };
  return {
    ...state,
    rootId: snapshot.rootId,
    run: snapshot.run ?? null,
    selfParticipant: snapshot.selfParticipant,
    ...(snapshot.caps !== undefined ? { caps: snapshot.caps } : { caps: undefined }),
    participants: [...snapshot.participants].sort((a, b) => a.createdAt - b.createdAt),
    messages: [...snapshot.messages].sort((a, b) => a.seq - b.seq),
    stateEntries: [...(snapshot.stateEntries ?? [])].sort((a, b) => a.key.localeCompare(b.key)),
    events: merged.events,
    headSeq: sameRoot ? Math.max(state.headSeq, snapshot.headSeq) : snapshot.headSeq,
    truncated: snapshot.truncated || merged.dropped,
    pendingAnswerCount:
      snapshot.pendingAnswerCount > 0 ? snapshot.pendingAnswerCount : countPendingAnswers(snapshot.messages),
    loading: false,
    refreshing: false,
    hasLoaded: true,
    error: null,
  };
}

export function applyCoordinationEvent(
  state: CoordinationRunState,
  event: CoordJournalEventDto,
): CoordinationRunState {
  if (state.rootId === null) return state;
  if (event.rootId !== undefined && event.rootId !== state.rootId) return state;
  if (state.events.some((existing) => existing.seq === event.seq)) return state;
  const merged = mergeEvents(state.events, [event], Math.max(MAX_COORDINATION_EVENTS, state.events.length));
  return {
    ...state,
    events: merged.events,
    headSeq: Math.max(state.headSeq, event.seq),
    truncated: state.truncated || merged.dropped,
  };
}

export function parseCoordinationPluginEvent(item: PluginStreamItem): CoordJournalEventDto | null {
  if (item.pluginId !== 'coordination') return null;
  const data = item.event.data;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (
    typeof record['seq'] !== 'number' ||
    typeof record['type'] !== 'string' ||
    typeof record['ts'] !== 'number'
  ) {
    return null;
  }
  const rawData = record['data'];
  return {
    seq: record['seq'],
    type: record['type'],
    ...(typeof record['rootId'] === 'string' ? { rootId: record['rootId'] } : {}),
    ...(typeof record['subjectId'] === 'string' ? { subjectId: record['subjectId'] } : {}),
    data:
      typeof rawData === 'object' && rawData !== null && !Array.isArray(rawData)
        ? (rawData as Record<string, unknown>)
        : {},
    ts: record['ts'],
  };
}

export function selectPendingInbox(state: CoordinationRunState): readonly CoordMessageDto[] {
  return state.messages
    .filter(
      (message) =>
        (message.kind === 'question' || message.kind === 'escalation') &&
        (message.status === 'pending' || message.status === 'delivered'),
    )
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function selectParticipantEvents(
  state: CoordinationRunState,
  participantId: string,
): readonly CoordJournalEventDto[] {
  return state.events.filter((event) => event.subjectId === participantId);
}

export function selectChildrenByParent(
  participants: readonly CoordParticipantDto[],
): ReadonlyMap<string | null, readonly CoordParticipantDto[]> {
  const map = new Map<string | null, CoordParticipantDto[]>();
  for (const participant of participants) {
    const key = participant.parentId;
    const list = map.get(key) ?? [];
    list.push(participant);
    map.set(key, list);
  }
  return map;
}

export function selectChannels(messages: readonly CoordMessageDto[]): readonly CoordChannelSummaryDto[] {
  const map = new Map<
    string,
    { slug: string; address: string; messageCount: number; lastMessageAt: number; participants: Set<string> }
  >();
  for (const msg of messages) {
    if (!isChannelAddress(msg.to)) continue;
    const slug = channelSlug(msg.to);
    const existing = map.get(slug);
    if (existing === undefined) {
      map.set(slug, {
        slug,
        address: msg.to,
        messageCount: 1,
        lastMessageAt: msg.createdAt,
        participants: new Set([msg.from]),
      });
    } else {
      existing.messageCount += 1;
      if (msg.createdAt > existing.lastMessageAt) existing.lastMessageAt = msg.createdAt;
      existing.participants.add(msg.from);
    }
  }
  return [...map.values()]
    .map((entry) => ({
      slug: entry.slug,
      address: entry.address,
      messageCount: entry.messageCount,
      lastMessageAt: entry.lastMessageAt,
      participants: [...entry.participants],
    }))
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
}

export interface CoordinationRunStoreOptions {
  readonly sessionId: string;
  readonly rootId?: string | undefined;
  readonly client: CoordinationRunClient;
  readonly refreshDebounceMs?: number;
}

export class CoordinationRunStore {
  readonly #sessionId: string;
  readonly #rootId?: string | undefined;
  readonly #client: CoordinationRunClient;
  readonly #refreshDebounceMs: number;
  readonly #listeners = new Set<() => void>();
  #state: CoordinationRunState;
  #refreshTimer: ReturnType<typeof setTimeout> | null = null;
  #refreshInFlight: Promise<void> | null = null;
  #refreshQueued = false;
  #disposed = false;

  constructor(options: CoordinationRunStoreOptions) {
    this.#sessionId = options.sessionId;
    this.#rootId = options.rootId;
    this.#client = options.client;
    this.#refreshDebounceMs = options.refreshDebounceMs ?? COORD_REFRESH_DEBOUNCE_MS;
    this.#state = createInitialCoordinationRunState(options.sessionId, { loading: true });
  }

  getState = (): CoordinationRunState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #setState(next: CoordinationRunState): void {
    if (next === this.#state) return;
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#refreshTimer !== null) clearTimeout(this.#refreshTimer);
    this.#refreshTimer = null;
    this.#listeners.clear();
  }

  async #fetchSnapshot(): Promise<CoordinationRunSnapshot> {
    if (this.#rootId !== undefined && this.#client.getCoordinationRun !== undefined) {
      return this.#client.getCoordinationRun(this.#rootId);
    }
    return this.#client.coordinationRun(this.#sessionId);
  }

  async load(): Promise<void> {
    if (this.#disposed) return;
    this.#setState({ ...this.#state, loading: !this.#state.hasLoaded, error: null });
    try {
      const snapshot = await this.#fetchSnapshot();
      if (this.#disposed) return;
      this.#setState(applyCoordinationRunSnapshot(this.#state, snapshot));
    } catch (error) {
      if (this.#disposed) return;
      this.#setState({
        ...this.#state,
        loading: false,
        refreshing: false,
        error: errorMessage(error),
      });
    }
  }

  async refreshNow(): Promise<void> {
    if (this.#disposed) return;
    this.#setState({ ...this.#state, refreshing: true });
    try {
      const snapshot = await this.#fetchSnapshot();
      if (this.#disposed) return;
      this.#setState(applyCoordinationRunSnapshot(this.#state, snapshot));
    } catch (error) {
      if (this.#disposed) return;
      this.#setState({
        ...this.#state,
        refreshing: false,
        error: errorMessage(error),
      });
    }
  }

  handlePluginEvent(item: PluginStreamItem): void {
    if (this.#disposed) return;
    if (item.event.data !== null && typeof item.event.data === 'object') {
      const record = item.event.data as Record<string, unknown>;
      if (record['seq'] === undefined && typeof record['sessionId'] === 'string') {
        if (this.#state.rootId !== null) this.scheduleRefresh();
        return;
      }
    }
    const event = parseCoordinationPluginEvent(item);
    if (event === null) return;
    if (this.#state.rootId !== null && event.rootId !== undefined && event.rootId !== this.#state.rootId) {
      return;
    }
    if (this.#state.rootId === null && event.rootId !== undefined) return;
    this.#setState(applyCoordinationEvent(this.#state, event));
    this.scheduleRefresh();
  }

  scheduleRefresh(): void {
    if (this.#disposed) return;
    if (this.#refreshTimer !== null) clearTimeout(this.#refreshTimer);
    this.#refreshTimer = setTimeout(() => {
      this.#refreshTimer = null;
      void this.#runCoalescedRefresh();
    }, this.#refreshDebounceMs);
  }

  async #runCoalescedRefresh(): Promise<void> {
    if (this.#disposed) return;
    if (this.#refreshInFlight !== null) {
      this.#refreshQueued = true;
      return;
    }
    this.#refreshInFlight = this.refreshNow();
    try {
      await this.#refreshInFlight;
    } finally {
      this.#refreshInFlight = null;
    }
    if (this.#refreshQueued && !this.#disposed) {
      this.#refreshQueued = false;
      await this.#runCoalescedRefresh();
    }
  }

  /** Flush any scheduled refresh immediately (tests / manual refresh). */
  async flushRefresh(): Promise<void> {
    if (this.#refreshTimer !== null) {
      clearTimeout(this.#refreshTimer);
      this.#refreshTimer = null;
    }
    await this.#runCoalescedRefresh();
  }

  async replyMessage(
    messageId: string,
    payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
  ): Promise<void> {
    await this.#client.replyCoordinationMessage(messageId, payload);
    await this.refreshNow();
  }

  async sendInstruction(
    input: Parameters<CoordinationRunClient['sendCoordinationMessage']>[0],
  ): Promise<void> {
    await this.#client.sendCoordinationMessage(input);
    await this.refreshNow();
  }

  async cancelParticipant(
    id: string,
    body: { readonly reason?: string; readonly cascade?: boolean },
  ): Promise<void> {
    await this.#client.cancelCoordinationParticipant(id, body);
    await this.refreshNow();
  }

  async integrateParticipant(
    id: string,
    body: Parameters<CoordinationRunClient['integrateCoordinationParticipant']>[1],
  ): Promise<CoordIntegrateResultDto> {
    const result = await this.#client.integrateCoordinationParticipant(id, body);
    if (body.dryRun !== true) {
      await this.refreshNow();
    }
    return result;
  }

  async closeRun(
    state: 'completed' | 'failed' | 'cancelled',
    opts?: { readonly cancelActive?: boolean; readonly reason?: string },
  ): Promise<void> {
    const rootId = this.#state.rootId;
    if (rootId === null || this.#client.closeCoordinationRun === undefined) return;
    await this.#client.closeCoordinationRun(rootId, {
      state,
      ...(opts?.cancelActive !== undefined ? { cancelActive: opts.cancelActive } : {}),
      ...(opts?.reason !== undefined ? { reason: opts.reason } : {}),
    });
    await this.refreshNow();
  }

  async putStateEntry(
    key: string,
    value: unknown,
    expectedVersion?: number,
  ): Promise<CoordStateEntryDto | null> {
    const rootId = this.#state.rootId;
    if (rootId === null || this.#client.coordinationStatePut === undefined) return null;
    const res = await this.#client.coordinationStatePut(rootId, key, {
      value,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(this.#state.selfParticipant !== null ? { updatedBy: this.#state.selfParticipant.id } : {}),
    });
    await this.refreshNow();
    return res.entry;
  }

  async deleteStateEntry(key: string, expectedVersion?: number): Promise<boolean> {
    const rootId = this.#state.rootId;
    if (rootId === null || this.#client.coordinationStateDelete === undefined) return false;
    const res = await this.#client.coordinationStateDelete(rootId, key, {
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(this.#state.selfParticipant !== null ? { updatedBy: this.#state.selfParticipant.id } : {}),
    });
    await this.refreshNow();
    return res.deleted;
  }

  async sendChannelMessage(
    slug: string,
    body: string,
    opts?: {
      readonly kind?: 'notice' | 'instruction' | 'progress' | 'question';
      readonly meta?: Readonly<Record<string, unknown>>;
    },
  ): Promise<void> {
    const rootId = this.#state.rootId;
    if (rootId === null) return;
    await this.#client.sendCoordinationMessage({
      to: channelAddress(slug),
      rootId,
      ...(this.#state.selfParticipant !== null
        ? { from: this.#state.selfParticipant.address }
        : this.#sessionId !== ''
          ? { fromSessionId: this.#sessionId }
          : {}),
      kind: opts?.kind ?? 'notice',
      body,
      ...(opts?.meta !== undefined ? { meta: opts.meta } : {}),
    });
    await this.refreshNow();
  }

  async fetchParticipantDiff(
    participantId: string,
    opts?: { readonly stat?: boolean },
  ): Promise<CoordWorkspaceDiffDto | null> {
    if (this.#client.coordinationParticipantDiff === undefined) return null;
    return this.#client.coordinationParticipantDiff(participantId, opts);
  }

  async loadOlder(): Promise<number> {
    const rootId = this.#state.rootId;
    if (rootId === null) return 0;
    const oldest = this.#state.events[0]?.seq;
    const result = await this.#client.coordinationJournal({
      rootId,
      limit: 100,
      ...(oldest !== undefined ? { beforeSeq: oldest } : {}),
    });
    if (this.#disposed || result.events.length === 0) return 0;
    const merged = mergeEvents(this.#state.events, result.events, MAX_LOADED_EVENTS);
    this.#setState({
      ...this.#state,
      events: merged.events,
      truncated: this.#state.truncated || merged.dropped,
    });
    return result.events.length;
  }
}
