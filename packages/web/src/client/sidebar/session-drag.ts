import { DraggedSessionSchema, parseJsonWith } from '../lib/boundary-schemas.ts';

export const SESSION_DRAG_MIME = 'application/x-dirijen-session';

export interface DraggedSessionPayload {
  sessionId: string;
  sourceWorkspaceId: string;
  adapterId?: string | undefined;
  title?: string | undefined;
  cwd?: string | undefined;
  archived?: boolean | undefined;
}

/**
 * The payload of the drag in progress. A drop target may not read the data until
 * the drop, yet the zones name the chat while it is still being dragged.
 */
let inFlight: DraggedSessionPayload | null = null;

/** `null` for a drag that started in another window. */
export function draggedSessionInFlight(): DraggedSessionPayload | null {
  return inFlight;
}

/** Serialize a dragged conversation identity onto the HTML5 DataTransfer payload. */
export function writeDraggedSession(dataTransfer: DataTransfer, payload: DraggedSessionPayload): void {
  dataTransfer.effectAllowed = 'copyMove';
  dataTransfer.setData(SESSION_DRAG_MIME, JSON.stringify(payload));
  inFlight = payload;
  globalThis.addEventListener?.(
    'dragend',
    () => {
      inFlight = null;
    },
    { once: true },
  );
}

/** Check whether the active drag carries a conversation payload (usable during dragover). */
export function hasDraggedSessionType(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(SESSION_DRAG_MIME);
}

/** Parse a dropped conversation payload from DataTransfer on drop. */
export function readDraggedSession(
  dataTransfer: DataTransfer | null | undefined,
): DraggedSessionPayload | null {
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(SESSION_DRAG_MIME);
  if (!raw) return null;
  const payload = parseJsonWith(raw, DraggedSessionSchema);
  if (payload === null) return null;
  const { sessionId, sourceWorkspaceId, adapterId, title, cwd, archived } = payload;
  return {
    sessionId,
    sourceWorkspaceId,
    ...(adapterId === undefined ? {} : { adapterId }),
    ...(title === undefined ? {} : { title }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(archived === true ? { archived } : {}),
  };
}
