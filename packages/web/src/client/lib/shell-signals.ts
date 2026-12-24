/**
 * Typed cross-tree signals for the shell.
 *
 * These used to be untyped `window.dispatchEvent(new CustomEvent('dirijen:…'))`
 * strings: a typo in the producer or the listener failed silently, and the payload
 * was `unknown` at every hop. One module owns the vocabulary instead.
 */

import {
  type CrossPanelFileTarget,
  consumePendingParticipant,
  consumePendingTarget,
  crewGlanceAccepted,
  pendingTargetAfterRequest,
  unregisterCrewGlanceHandler,
} from './shell-signal-state.ts';
import { createTypedSignal } from './typed-signal.ts';

type Listener<T> = (value: T) => void;

const createSignal = createTypedSignal;

/** "Focus the sidebar conversation filter" (⌘K). */
export const focusSearchSignal = createSignal<void>();

/** "The touch pane-swipe mode changed elsewhere; re-read it." */
export const paneSwipeModeSignal = createSignal<void>();

export type { CrossPanelFileTarget } from './shell-signal-state.ts';

let pendingOpenFile: CrossPanelFileTarget | null = null;
let pendingOpenGitDiff: CrossPanelFileTarget | null = null;

/** Cross-navigate from Changes -> Files and open `target.path`. */
export const openFileSignal = {
  ...createSignal<CrossPanelFileTarget>(),
  request(target: CrossPanelFileTarget): void {
    pendingOpenFile = pendingTargetAfterRequest(pendingOpenFile, target);
    this.emit(target);
  },
  consumePending(sessionId: string): CrossPanelFileTarget | null {
    const consumed = consumePendingTarget(pendingOpenFile, sessionId);
    pendingOpenFile = consumed.next;
    return consumed.matched;
  },
};

/** Cross-navigate from Files -> Changes and open `target.path`'s diff. */
export const openGitDiffSignal = {
  ...createSignal<CrossPanelFileTarget>(),
  request(target: CrossPanelFileTarget): void {
    pendingOpenGitDiff = pendingTargetAfterRequest(pendingOpenGitDiff, target);
    this.emit(target);
  },
  consumePending(sessionId: string): CrossPanelFileTarget | null {
    const consumed = consumePendingTarget(pendingOpenGitDiff, sessionId);
    pendingOpenGitDiff = consumed.next;
    return consumed.matched;
  },
};

/** "Open the Agents inspector on a specific tab." */
export const agentsPanelTabSignal = createSignal<'run' | 'inbox' | 'state' | 'activity'>();

let pendingAgentsFocusParticipant: string | null = null;
const focusParticipantListeners = createSignal<string>();

/** "Focus a participant in the Run tab after resolving a transcript mention chip or stage click." */
export const agentsFocusParticipantSignal = {
  emit(participantId: string): void {
    focusParticipantListeners.emit(participantId);
  },
  subscribe(listener: Listener<string>): () => void {
    return focusParticipantListeners.subscribe(listener);
  },
  /** Emit now and remember the target until the Agents panel mounts. */
  request(participantId: string): void {
    pendingAgentsFocusParticipant = pendingTargetAfterRequest(pendingAgentsFocusParticipant, participantId);
    focusParticipantListeners.emit(participantId);
  },
  consumePending(): string | null {
    const consumed = consumePendingParticipant(pendingAgentsFocusParticipant);
    pendingAgentsFocusParticipant = consumed.next;
    return consumed.matched;
  },
};

/** "Show a short hint in the Run tab (e.g. coordinator hasn't prepared a mention yet)." */
export const agentsRunHintSignal = createSignal<string | null>();

/** "Open the in-thread Glance Card for this participant if the live agent strip is mounted." */
let crewGlanceHandler: ((participantId: string) => boolean) | null = null;

export function registerCrewGlanceHandler(handler: (participantId: string) => boolean): () => void {
  crewGlanceHandler = handler;
  return () => {
    crewGlanceHandler = unregisterCrewGlanceHandler(crewGlanceHandler, handler);
  };
}

/** Returns true when a mounted live surface accepted the Glance Card request. */
export function requestCrewGlance(participantId: string): boolean {
  return crewGlanceAccepted(crewGlanceHandler?.(participantId));
}
