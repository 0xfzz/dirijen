/** Drag-and-drop payload MIME + parsing for composer prompt references. */
export const REFERENCE_DRAG_MIME = 'application/x-dirijen-reference';

export function hasDraggedReferenceType(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(REFERENCE_DRAG_MIME);
}

export function readDraggedReferenceId(dataTransfer: DataTransfer | null | undefined): string | null {
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(REFERENCE_DRAG_MIME);
  return raw.trim() !== '' ? raw.trim() : null;
}
