/**
 * Public transcript viewport contracts and view constants.
 */

import type { Message, Session } from '@dirijen/web-sdk';
import type { RefObject } from 'react';
import { FALLBACK_VIEWPORT_HEIGHT_PX } from '../lib/ui-geometry.ts';
import { VIRTUAL_TRANSCRIPT_THRESHOLD } from './virtual-transcript.ts';

export { FALLBACK_VIEWPORT_HEIGHT_PX };

export interface TranscriptScrollTarget {
  scrollIntoView(options?: ScrollIntoViewOptions): void;
}

/**
 * Narrow DOM viewport port used by the transcript handle. Tests can inject a
 * fake port; the browser adapter is the only place that queries transcript rows.
 */
export interface TranscriptDomPort {
  findTask(taskId: string, messageId: string): TranscriptScrollTarget | null;
  findMessage(messageId: string): TranscriptScrollTarget | null;
}

export interface TranscriptViewportPorts {
  readonly now?: (() => number) | undefined;
  readonly scheduleFrame?: ((callback: () => void) => void) | undefined;
  readonly domPort?: TranscriptDomPort | null | undefined;
}

export interface TranscriptViewportHandle {
  scrollToBottom(): void;
  scrollToMessage(messageId: string): void;
  /** Scroll to the latest unresolved inline attention block from the message model. */
  scrollToAttention(): void;
  /** Scroll a background task block into view, opening its folded activity group first. */
  scrollToBackgroundTask(taskId: string): void;
}

export interface TranscriptViewProps {
  messages: readonly Message[];
  /** Receives the imperative viewport handle, so nothing has to guess a selector. */
  viewportRef?: RefObject<TranscriptViewportHandle | null> | undefined;
  loading: boolean;
  busy?: boolean;
  hasOlder?: boolean | undefined;
  loadingOlder?: boolean | undefined;
  initialVisibleCount?: number | undefined;
  onLoadOlder?: (() => void) | undefined;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
  /** Session context for the blank-thread canvas; omitted in standalone renders. */
  session?: Session | undefined;
  /** Optional injected clock/frame/DOM ports for deterministic tests/embedding. */
  viewportPorts?: TranscriptViewportPorts | undefined;
  /** Live git branch for the blank-thread canvas context row. */
  emptyBranchLabel?: string | null | undefined;
  /** Uncommitted change count; ranks the diff starter first when dirty. */
  emptyDirtyCount?: number | undefined;
  /** Dispatches a starter prompt into the session composer. */
  onSelectStarter?: ((prompt: string) => void) | undefined;
}

/** Distance from the bottom, in px, within which auto-follow stays locked to the bottom edge. */
export const AUTO_FOLLOW_THRESHOLD = 8;
/** Distance from the bottom, in px, before showing the Jump to latest pill (exceeds pb-16 = 64px). */
export const PIN_THRESHOLD = 72;
export const INITIAL_VISIBLE_MESSAGES = 60;
export const VISIBLE_WINDOW_STEP = 60;
/**
 * Safety valve (roadmap 1.4.1): true bidirectional windowing only engages
 * beyond this many messages (50, so both the 100-message remote session-open
 * scenario and the 250-message benchmark are windowed — rendering 100 rich
 * rows unvirtualized costs ~500 ms under 4× CPU slowdown). Lists at/below it
 * keep the `visibleLimit` behaviour above
 * verbatim; above it the virtual branches below (bottom-pinning,
 * scroll-to-message, show-earlier, older-page prepend compensation) are
 * size-independent and already battle-tested on longer lists.
 */
export const VIRTUALIZE_MESSAGE_THRESHOLD = VIRTUAL_TRANSCRIPT_THRESHOLD;

export function distanceFromBottom(node: HTMLElement): number {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}

/**
 * The scrolling thread.
 *
 * Stays pinned to the bottom while the user is there, and offers a jump-to-latest
 * button the moment they scroll up — so streaming text never yanks the view away
 * from something they are reading.
 */
