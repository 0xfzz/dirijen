/**
 * Single owner for transcript viewport state: follow/pin flags, scroll metrics,
 * virtual window geometry/measurements/focus/floor, visible local window,
 * pending jumps, reveal/anchor bookkeeping, and the React-facing snapshot.
 *
 * Hooks receive DOM handles by ref only; all rendered and non-rendered viewport
 * state lives here so offsets/heights/visible ranges cannot drift between a
 * React mirror and an imperative ref.
 */
import { createObservableStore, type Message, type ObservableStore } from '@dirijen/web-sdk';
import type { RunningBackgroundTask } from './running-tasks.ts';
import type { PrependRevealRequest, ScrollAnchorSnapshot } from './transcript-anchor.ts';
import { pinnedForDistance } from './transcript-scroll-policy.ts';
import { FALLBACK_VIEWPORT_HEIGHT_PX, VIRTUALIZE_MESSAGE_THRESHOLD } from './transcript-view-types.ts';
import {
  createVirtualTranscriptAdapter,
  createWindowComputer,
  offsetForIndex,
  VIRTUAL_TRANSCRIPT_OVERSCAN,
  type VirtualTranscriptAdapter,
  type VirtualWindow,
} from './virtual-transcript.ts';

export interface TranscriptScrollMetrics {
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

export interface TranscriptScrollBox {
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

export interface VirtualScrollPosition {
  readonly scrollTop: number;
  readonly viewportHeight: number;
}

export interface VirtualFocus {
  readonly index: number;
  readonly nonce: number;
}

export interface VirtualTrackState {
  readonly firstId: string | null;
  readonly wasVirtual: boolean;
}

export interface TranscriptViewportSnapshot {
  readonly visibleLimit: number;
  readonly hiddenCount: number;
  readonly pinned: boolean;
  readonly isVirtual: boolean;
  readonly effectiveHeights: readonly number[];
  readonly virtualWindow: VirtualWindow | null;
  readonly virtualFocus: VirtualFocus | null;
  readonly virtualStartFloor: number | null;
  readonly revealRequest: PrependRevealRequest | null;
  readonly measuredVersion: number;
  readonly pendingFocusMessageId: string | null;
  readonly pendingTaskJump: RunningBackgroundTask | null;
}

const EMPTY_METRICS: TranscriptScrollMetrics = { scrollTop: 0, clientHeight: 0, scrollHeight: 0 };
const EMPTY_SCROLL_BOX: TranscriptScrollBox = { clientHeight: 0, scrollHeight: 0 };
const EMPTY_HEIGHTS: readonly number[] = [];

function sameWindow(a: VirtualWindow, b: VirtualWindow): boolean {
  return (
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.topSpacerPx === b.topSpacerPx &&
    a.bottomSpacerPx === b.bottomSpacerPx &&
    a.totalHeightPx === b.totalHeightPx
  );
}

function cancelFrame(frameId: number | null): void {
  if (frameId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameId);
  }
}

function sameSnapshot(a: TranscriptViewportSnapshot, b: TranscriptViewportSnapshot): boolean {
  return (
    a.visibleLimit === b.visibleLimit &&
    a.hiddenCount === b.hiddenCount &&
    a.pinned === b.pinned &&
    a.isVirtual === b.isVirtual &&
    a.effectiveHeights === b.effectiveHeights &&
    a.virtualWindow === b.virtualWindow &&
    a.virtualFocus === b.virtualFocus &&
    a.virtualStartFloor === b.virtualStartFloor &&
    a.revealRequest === b.revealRequest &&
    a.measuredVersion === b.measuredVersion &&
    a.pendingFocusMessageId === b.pendingFocusMessageId &&
    a.pendingTaskJump === b.pendingTaskJump
  );
}

export interface SyncTranscriptViewportInput {
  readonly messages: readonly Message[];
  readonly sessionId: string | null;
  readonly initialVisibleCount: number;
}

export class TranscriptViewportStore {
  private messages: readonly Message[] = [];
  private synced = false;
  private isVirtual = false;
  private visibleLimit: number;
  private pinned = true;
  private autoFollow = true;
  private metrics: TranscriptScrollMetrics = EMPTY_METRICS;
  private scrollBox: TranscriptScrollBox = EMPTY_SCROLL_BOX;
  private jumping = false;
  private layoutSettling = false;
  private suppressAnchor = false;
  private applyingAnchor: number | null = null;
  private revealRequest: PrependRevealRequest | null = null;
  private pendingFocusMessageId: string | null = null;
  private pendingTaskJump: RunningBackgroundTask | null = null;
  private prevSessionId: string | null = null;
  private prevFirstMessageId: string | null = null;
  private jumpFrameId: number | null = null;
  private layoutFrameId: number | null = null;
  private touchStartY: number | null = null;

  private readonly measuredHeights = new Map<string, number>();
  private readonly virtualAdapter: VirtualTranscriptAdapter = createVirtualTranscriptAdapter(
    this.measuredHeights,
  );
  private readonly windowComputer = createWindowComputer();
  private virtualScroll: VirtualScrollPosition = {
    scrollTop: 0,
    viewportHeight: FALLBACK_VIEWPORT_HEIGHT_PX,
  };
  private virtualFocus: VirtualFocus | null = null;
  private virtualStartFloor: number | null = null;
  private measuredVersion = 0;
  private lastEffectiveMessages: readonly Message[] | null = null;
  private lastEffectiveVersion = -1;
  private lastEffectiveVirtual = false;
  private effectiveHeights: readonly number[] = EMPTY_HEIGHTS;
  private virtualWindow: VirtualWindow | null = null;
  private virtualTrack: VirtualTrackState = { firstId: null, wasVirtual: false };

  private anchor: ScrollAnchorSnapshot | null = null;
  private anchorLock = false;
  private anchorRestore: (() => void) | null = null;
  private anchorSettleFrameId: number | null = null;
  private anchorSettleAttempts = 0;
  private prevAnchorVirtual: boolean;
  private prevAnchorFirstId: string | null = null;
  private anchorCaptureHandler: (lock?: boolean) => void = () => {};
  private anchorCancelHandler: () => void = () => {};

  private readonly snapshotStore: ObservableStore<TranscriptViewportSnapshot>;

  constructor(options: { readonly initialVisibleCount: number }) {
    this.visibleLimit = options.initialVisibleCount;
    this.prevAnchorVirtual = false;
    this.snapshotStore = createObservableStore(this.buildSnapshot(), {
      equals: sameSnapshot,
      dedupe: true,
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    return this.snapshotStore.subscribe(listener);
  };

  getSnapshot = (): TranscriptViewportSnapshot => this.snapshotStore.getSnapshot();

  private buildSnapshot(): TranscriptViewportSnapshot {
    return {
      visibleLimit: this.visibleLimit,
      hiddenCount: Math.max(0, this.messages.length - this.visibleLimit),
      pinned: this.pinned,
      isVirtual: this.isVirtual,
      effectiveHeights: this.effectiveHeights,
      virtualWindow: this.virtualWindow,
      virtualFocus: this.virtualFocus,
      virtualStartFloor: this.virtualStartFloor,
      revealRequest: this.revealRequest,
      measuredVersion: this.measuredVersion,
      pendingFocusMessageId: this.pendingFocusMessageId,
      pendingTaskJump: this.pendingTaskJump,
    };
  }

  private commitRendered(): boolean {
    return this.snapshotStore.set(this.buildSnapshot());
  }

  /** Render-time sync with message/session props; silent (no subscriber notify). */
  syncInput(input: SyncTranscriptViewportInput): void {
    const { messages, sessionId, initialVisibleCount } = input;
    const firstMessageId = messages[0]?.id ?? null;
    this.messages = messages;
    if (!this.synced) {
      this.synced = true;
      this.prevSessionId = sessionId;
      this.prevFirstMessageId = firstMessageId;
      this.prevAnchorFirstId = firstMessageId;
      const nextVirtual = messages.length > VIRTUALIZE_MESSAGE_THRESHOLD;
      this.isVirtual = nextVirtual;
      this.prevAnchorVirtual = nextVirtual;
      this.recomputeGeometry();
    } else if (sessionId !== this.prevSessionId) {
      this.prevSessionId = sessionId;
      this.prevFirstMessageId = firstMessageId;
      this.revealRequest = null;
      this.pendingFocusMessageId = null;
      this.pendingTaskJump = null;
      this.virtualFocus = null;
      this.virtualStartFloor = null;
      if (this.visibleLimit !== initialVisibleCount) {
        this.visibleLimit = initialVisibleCount;
      }
      const nextVirtual = messages.length > VIRTUALIZE_MESSAGE_THRESHOLD;
      if (nextVirtual !== this.isVirtual) {
        this.isVirtual = nextVirtual;
      }
      this.recomputeGeometry();
    } else {
      if (firstMessageId !== this.prevFirstMessageId) {
        const previousFirstId = this.prevFirstMessageId;
        this.prevFirstMessageId = firstMessageId;
        const prepended = previousFirstId !== null ? messages.findIndex((m) => m.id === previousFirstId) : -1;
        if (prepended > 0) {
          this.visibleLimit += prepended;
        } else if (this.visibleLimit !== initialVisibleCount) {
          this.visibleLimit = initialVisibleCount;
        }
      }
      const nextVirtual = messages.length > VIRTUALIZE_MESSAGE_THRESHOLD;
      if (nextVirtual !== this.isVirtual) {
        this.isVirtual = nextVirtual;
      }
      this.recomputeGeometry();
    }
    // Never notify during render; React reads the updated snapshot directly.
    this.snapshotStore.setSilent(this.buildSnapshot());
  }

  private recomputeGeometry(): void {
    if (
      this.lastEffectiveMessages !== this.messages ||
      this.lastEffectiveVersion !== this.measuredVersion ||
      this.lastEffectiveVirtual !== this.isVirtual
    ) {
      if (this.lastEffectiveMessages !== this.messages) {
        // Drop cached prefix reuse when the messages array is replaced.
      }
      this.lastEffectiveMessages = this.messages;
      this.lastEffectiveVersion = this.measuredVersion;
      this.lastEffectiveVirtual = this.isVirtual;
      this.effectiveHeights = this.isVirtual
        ? this.messages.map((message) => this.virtualAdapter.heightFor(message))
        : EMPTY_HEIGHTS;
    }
    this.recomputeVirtualWindow();
  }

  private recomputeVirtualWindow(): void {
    if (!this.isVirtual) {
      this.virtualWindow = null;
      return;
    }
    const focusIndex = this.virtualFocus?.index;
    const scrollTop =
      focusIndex !== undefined
        ? offsetForIndex(this.effectiveHeights, focusIndex)
        : this.autoFollow
          ? Number.POSITIVE_INFINITY
          : this.virtualScroll.scrollTop;
    const next = this.windowComputer.compute({
      count: this.messages.length,
      heights: this.effectiveHeights,
      scrollTop,
      viewportHeight: this.virtualScroll.viewportHeight,
      overscan: VIRTUAL_TRANSCRIPT_OVERSCAN,
      ...(focusIndex !== undefined ? { focusIndex } : {}),
      ...(this.virtualStartFloor !== null ? { startFloor: this.virtualStartFloor } : {}),
    });
    if (this.virtualWindow === null || !sameWindow(next, this.virtualWindow)) {
      this.virtualWindow = next;
    }
  }

  // --- Basic getters / actions ------------------------------------------------

  getIsVirtual(): boolean {
    return this.isVirtual;
  }

  getMessages(): readonly Message[] {
    return this.messages;
  }

  getHiddenCount(): number {
    return Math.max(0, this.messages.length - this.visibleLimit);
  }

  getVisibleLimit(): number {
    return this.visibleLimit;
  }

  setVisibleLimit(value: number | ((previous: number) => number)): void {
    const next = typeof value === 'function' ? value(this.visibleLimit) : value;
    if (next === this.visibleLimit) return;
    this.visibleLimit = next;
    this.commitRendered();
  }

  getAutoFollow(): boolean {
    return this.autoFollow;
  }

  setAutoFollow(value: boolean): void {
    if (value === this.autoFollow) return;
    this.autoFollow = value;
    this.recomputeVirtualWindow();
    this.commitRendered();
  }

  getPinned(): boolean {
    return this.pinned;
  }

  setPinned(value: boolean): void {
    if (value === this.pinned) return;
    this.pinned = value;
    this.commitRendered();
  }

  updatePinnedForDistance(distance: number): boolean {
    const next = pinnedForDistance(distance);
    if (next === this.pinned) return false;
    this.pinned = next;
    this.commitRendered();
    return true;
  }

  unpinForScroll(): void {
    this.autoFollow = false;
    if (this.pinned) {
      this.pinned = false;
      this.commitRendered();
    }
  }

  getMetrics(): TranscriptScrollMetrics {
    return this.metrics;
  }

  getScrollBox(): TranscriptScrollBox {
    return this.scrollBox;
  }

  recordScrollMetrics(
    scrollTop: number,
    clientHeight: number,
    scrollHeight: number,
  ): { readonly previous: TranscriptScrollMetrics; readonly previousBox: TranscriptScrollBox } {
    const previous = this.metrics;
    const previousBox = this.scrollBox;
    this.metrics = { scrollTop, clientHeight, scrollHeight };
    this.scrollBox = { clientHeight, scrollHeight };
    return { previous, previousBox };
  }

  setMetrics(scrollTop: number, clientHeight: number, scrollHeight: number): void {
    this.metrics = { scrollTop, clientHeight, scrollHeight };
  }

  setScrollBox(clientHeight: number, scrollHeight: number): void {
    this.scrollBox = { clientHeight, scrollHeight };
  }

  getTouchStartY(): number | null {
    return this.touchStartY;
  }

  setTouchStartY(value: number | null): void {
    this.touchStartY = value;
  }

  isJumping(): boolean {
    return this.jumping;
  }

  setJumping(value: boolean): void {
    this.jumping = value;
  }

  isLayoutSettling(): boolean {
    return this.layoutSettling;
  }

  setLayoutSettling(value: boolean): void {
    this.layoutSettling = value;
  }

  isSuppressAnchor(): boolean {
    return this.suppressAnchor;
  }

  setSuppressAnchor(value: boolean): void {
    this.suppressAnchor = value;
  }

  getApplyingAnchor(): number | null {
    return this.applyingAnchor;
  }

  setApplyingAnchor(value: number | null): void {
    this.applyingAnchor = value;
  }

  getRevealRequest(): PrependRevealRequest | null {
    return this.revealRequest;
  }

  setRevealRequest(value: PrependRevealRequest | null): void {
    if (this.revealRequest === value) return;
    this.revealRequest = value;
    this.commitRendered();
  }

  getPendingFocusMessageId(): string | null {
    return this.pendingFocusMessageId;
  }

  setPendingFocusMessageId(value: string | null): void {
    if (this.pendingFocusMessageId === value) return;
    this.pendingFocusMessageId = value;
    this.commitRendered();
  }

  /** Clear a pending focus only when it still names `messageId` (stale-safe). */
  consumePendingFocus(messageId: string): boolean {
    if (this.pendingFocusMessageId !== messageId) return false;
    this.pendingFocusMessageId = null;
    this.commitRendered();
    return true;
  }

  getPendingTaskJump(): RunningBackgroundTask | null {
    return this.pendingTaskJump;
  }

  setPendingTaskJump(value: RunningBackgroundTask | null): void {
    if (this.pendingTaskJump === value) return;
    this.pendingTaskJump = value;
    this.commitRendered();
  }

  /** Clear a pending task jump only when it still names `taskId` (stale-safe). */
  consumePendingTaskJump(taskId: string): boolean {
    if (this.pendingTaskJump?.taskId !== taskId) return false;
    this.pendingTaskJump = null;
    this.commitRendered();
    return true;
  }

  // --- Virtual geometry -------------------------------------------------------

  getVirtualScroll(): VirtualScrollPosition {
    return this.virtualScroll;
  }

  getVirtualFocus(): VirtualFocus | null {
    return this.virtualFocus;
  }

  getVirtualStartFloor(): number | null {
    return this.virtualStartFloor;
  }

  getEffectiveHeights(): readonly number[] {
    return this.effectiveHeights;
  }

  getVirtualWindow(): VirtualWindow | null {
    return this.virtualWindow;
  }

  getVirtualViewportHeight(): number {
    return this.virtualScroll.viewportHeight;
  }

  getVirtualTrack(): VirtualTrackState {
    return this.virtualTrack;
  }

  setVirtualTrack(next: VirtualTrackState): void {
    this.virtualTrack = next;
  }

  updateVirtualScroll(next: VirtualScrollPosition): void {
    this.virtualScroll = { scrollTop: next.scrollTop, viewportHeight: next.viewportHeight };
    this.recomputeVirtualWindow();
    this.commitRendered();
  }

  /**
   * Live scroll-event sync: update the internal scroll anchor on every event and
   * only commit/notify when the mounted window's geometry actually changes.
   */
  syncVirtualScrollFromMetrics(next: VirtualScrollPosition): void {
    this.virtualScroll = { scrollTop: next.scrollTop, viewportHeight: next.viewportHeight };
    if (this.effectiveHeights.length === 0) return;
    const desired = this.windowComputer.compute({
      count: this.effectiveHeights.length,
      heights: this.effectiveHeights,
      scrollTop: next.scrollTop,
      viewportHeight: next.viewportHeight,
      overscan: VIRTUAL_TRANSCRIPT_OVERSCAN,
      ...(this.virtualStartFloor !== null ? { startFloor: this.virtualStartFloor } : {}),
    });
    if (this.virtualWindow === null || !sameWindow(desired, this.virtualWindow)) {
      this.virtualWindow = desired;
      this.commitRendered();
    }
  }

  updateVirtualFocus(next: VirtualFocus | null): void {
    if (
      next === null
        ? this.virtualFocus === null
        : this.virtualFocus !== null &&
          this.virtualFocus.index === next.index &&
          this.virtualFocus.nonce === next.nonce
    ) {
      return;
    }
    this.virtualFocus = next;
    this.recomputeVirtualWindow();
    this.commitRendered();
  }

  updateVirtualStartFloor(next: number | null): void {
    if (next === this.virtualStartFloor) return;
    this.virtualStartFloor = next;
    this.recomputeVirtualWindow();
    this.commitRendered();
  }

  getMeasuredVersion(): number {
    return this.measuredVersion;
  }

  updateMeasuredVersion(updater: (value: number) => number): void {
    const next = updater(this.measuredVersion);
    if (next === this.measuredVersion) return;
    this.measuredVersion = next;
    this.recomputeGeometry();
    this.commitRendered();
  }

  setMeasuredVersion(value: number): void {
    this.updateMeasuredVersion(() => value);
  }

  recordMeasured(messageId: string, contentHeightPx: number): boolean {
    return this.virtualAdapter.recordMeasured(messageId, contentHeightPx);
  }

  measuredHeight(messageId: string): number | undefined {
    return this.virtualAdapter.measuredHeight(messageId);
  }

  // --- Animation frame handles ------------------------------------------------

  getJumpFrameId(): number | null {
    return this.jumpFrameId;
  }

  setJumpFrameId(id: number | null): void {
    this.jumpFrameId = id;
  }

  clearJumpFrame(): void {
    cancelFrame(this.jumpFrameId);
    this.jumpFrameId = null;
  }

  getLayoutFrameId(): number | null {
    return this.layoutFrameId;
  }

  setLayoutFrameId(id: number | null): void {
    this.layoutFrameId = id;
  }

  clearLayoutFrame(): void {
    cancelFrame(this.layoutFrameId);
    this.layoutFrameId = null;
  }

  // --- Anchor bookkeeping -----------------------------------------------------

  getAnchor(): ScrollAnchorSnapshot | null {
    return this.anchor;
  }

  setAnchor(snapshot: ScrollAnchorSnapshot | null, lock = false): void {
    this.anchor = snapshot;
    if (lock) this.anchorLock = true;
    if (snapshot === null) this.anchorLock = false;
  }

  isAnchorLocked(): boolean {
    return this.anchorLock;
  }

  setAnchorLock(value: boolean): void {
    this.anchorLock = value;
  }

  getAnchorRestore(): (() => void) | null {
    return this.anchorRestore;
  }

  setAnchorRestore(restore: (() => void) | null): void {
    this.anchorRestore = restore;
  }

  getAnchorSettleFrameId(): number | null {
    return this.anchorSettleFrameId;
  }

  setAnchorSettleFrameId(id: number | null): void {
    this.anchorSettleFrameId = id;
  }

  clearAnchorSettleFrame(): void {
    cancelFrame(this.anchorSettleFrameId);
    this.anchorSettleFrameId = null;
  }

  getAnchorSettleAttempts(): number {
    return this.anchorSettleAttempts;
  }

  setAnchorSettleAttempts(value: number): void {
    this.anchorSettleAttempts = value;
  }

  getPrevAnchorVirtual(): boolean {
    return this.prevAnchorVirtual;
  }

  setPrevAnchorVirtual(value: boolean): void {
    this.prevAnchorVirtual = value;
  }

  getPrevAnchorFirstId(): string | null {
    return this.prevAnchorFirstId;
  }

  setPrevAnchorFirstId(value: string | null): void {
    this.prevAnchorFirstId = value;
  }

  registerAnchorCapture(handler: (lock?: boolean) => void): void {
    this.anchorCaptureHandler = handler;
  }

  captureAnchor(lock?: boolean): void {
    this.anchorCaptureHandler(lock);
  }

  registerAnchorCancelSettle(handler: () => void): void {
    this.anchorCancelHandler = handler;
  }

  cancelAnchorSettle(): void {
    this.anchorCancelHandler();
  }
}
