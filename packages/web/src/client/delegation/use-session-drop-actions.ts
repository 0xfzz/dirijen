/**
 * Drag state and drop handling for chats dragged onto the composer.
 */
import type { PromptReference, Session } from '@dirijen/web-sdk';
import {
  type SessionDropActionSpec,
  type SessionDropSource,
  sessionDropActionExtensionPoint,
} from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { type DragEvent, useCallback, useMemo, useRef, useState } from 'react';
import {
  type DraggedSessionPayload,
  draggedSessionInFlight,
  hasDraggedSessionType,
  readDraggedSession,
} from '../sidebar/session-drag.ts';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import './session-drop-actions.ts';

/** A drop that names no zone (the editor itself) recalls: it never starts work. */
const FALLBACK_ACTION_ID = 'recall';

const sourceOf = (payload: DraggedSessionPayload, currentSessionId: string): SessionDropSource => ({
  sessionId: payload.sessionId,
  adapterId: payload.adapterId ?? '',
  title: payload.title ?? '',
  ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {}),
  current: payload.sessionId === currentSessionId,
  archived: payload.archived === true,
});

export function useSessionDropActions({
  sessionId,
  loadSession,
  insertReferenceAt,
  onRefused,
  handOverRefused = null,
}: {
  readonly sessionId: string;
  readonly loadSession: ((id: string) => Promise<Session>) | undefined;
  readonly insertReferenceAt: (reference: PromptReference, caret?: number) => void;
  readonly onRefused: (reason: string) => void;
  /** Why this chat cannot delegate at all, when it cannot. */
  readonly handOverRefused?: string | null | undefined;
}) {
  const contributions = useExtensionContributions(sessionDropActionExtensionPoint);
  const actions = useMemo(
    () =>
      contributions.map(({ spec }) =>
        spec.id === 'delegate' && handOverRefused !== null
          ? { ...spec, refusal: () => handOverRefused }
          : spec,
      ),
    [contributions, handOverRefused],
  );
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const enter = useCallback(() => {
    depth.current += 1;
    setDragging(true);
  }, []);
  const leave = useCallback(() => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragging(false);
  }, []);

  const perform = useCallback(
    (action: SessionDropActionSpec, source: SessionDropSource, caret?: number): void => {
      const refusal = action.refusal?.(source) ?? null;
      if (refusal !== null) {
        onRefused(refusal);
        return;
      }
      const reference = action.toReference(source);
      if (reference !== null) insertReferenceAt(reference, caret);
    },
    [insertReferenceAt, onRefused],
  );

  /** `true` when the event carried a chat and was consumed. */
  const drop = useCallback(
    (event: DragEvent<HTMLElement>, action?: SessionDropActionSpec, caret?: number): boolean => {
      const payload = readDraggedSession(event.dataTransfer);
      if (payload === null && !hasDraggedSessionType(event.dataTransfer)) return false;
      event.preventDefault();
      event.stopPropagation();
      depth.current = 0;
      setDragging(false);
      const chosen = action ?? actions.find((entry) => entry.id === FALLBACK_ACTION_ID);
      if (payload === null || chosen === undefined) return true;
      const source = sourceOf(payload, sessionId);
      if (source.adapterId !== '') {
        perform(chosen, source, caret);
        return true;
      }
      // An older payload without the harness: read the session before building its chip.
      void loadSession?.(payload.sessionId).then((fetched) => {
        perform(
          chosen,
          { ...source, adapterId: fetched.adapterId, title: sessionKnownTitle(fetched) ?? source.title },
          caret,
        );
      });
      return true;
    },
    [actions, loadSession, perform, sessionId],
  );

  const inFlight = dragging ? draggedSessionInFlight() : null;
  return {
    dragging,
    actions,
    source: inFlight === null ? null : sourceOf(inFlight, sessionId),
    enter,
    leave,
    drop,
  };
}
