/**
 * Pure pending-target and crew-glance helpers for `lib/shell-signals.ts`.
 *
 * Cross-panel navigation remembers one pending target per channel; it is
 * consumed only by a matching session and cleared after a match (a mismatch
 * leaves it for the addressed session). A crew glance is accepted only while a
 * handler is mounted.
 */
export interface CrossPanelFileTarget {
  readonly sessionId: string;
  readonly path: string;
}

export function pendingTargetAfterRequest<T>(_pending: T | null, target: T): T {
  return target;
}

export interface PendingTargetConsumption<T> {
  readonly next: T | null;
  readonly matched: T | null;
}

/** Consume a pending file/git-diff target only when the requesting session matches. */
export function consumePendingTarget(
  pending: CrossPanelFileTarget | null,
  sessionId: string,
): PendingTargetConsumption<CrossPanelFileTarget> {
  if (pending?.sessionId !== sessionId) return { next: pending, matched: null };
  return { next: null, matched: pending };
}

/** Consume the remembered participant focus target (single consumer). */
export function consumePendingParticipant(pending: string | null): PendingTargetConsumption<string> {
  return { next: null, matched: pending };
}

/** Unregister clears the handler only if the caller owns the current handler. */
export function unregisterCrewGlanceHandler<T>(current: T | null, handler: T): T | null {
  return current === handler ? null : current;
}

/** A mounted handler decides acceptance; no handler rejects. */
export function crewGlanceAccepted(handlerResult: boolean | undefined): boolean {
  return handlerResult ?? false;
}
