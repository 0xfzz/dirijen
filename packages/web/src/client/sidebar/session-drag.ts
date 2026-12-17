export const SESSION_DRAG_MIME = 'application/x-dirijen-session';

export interface DraggedSessionPayload {
  sessionId: string;
  sourceWorkspaceId: string;
  adapterId?: string | undefined;
  title?: string | undefined;
}

/** Serialize a dragged conversation identity onto the HTML5 DataTransfer payload. */
export function writeDraggedSession(dataTransfer: DataTransfer, payload: DraggedSessionPayload): void {
  dataTransfer.effectAllowed = 'copyMove';
  dataTransfer.setData(SESSION_DRAG_MIME, JSON.stringify(payload));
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
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { sessionId?: unknown }).sessionId === 'string' &&
      typeof (parsed as { sourceWorkspaceId?: unknown }).sourceWorkspaceId === 'string'
    ) {
      const record = parsed as {
        sessionId: string;
        sourceWorkspaceId: string;
        adapterId?: unknown;
        title?: unknown;
      };
      return {
        sessionId: record.sessionId,
        sourceWorkspaceId: record.sourceWorkspaceId,
        ...(typeof record.adapterId === 'string' ? { adapterId: record.adapterId } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
      };
    }
  } catch {
    return null;
  }
  return null;
}
