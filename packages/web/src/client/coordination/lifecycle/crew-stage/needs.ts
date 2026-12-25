/** Pick the next participant awaiting input, wrapping around from the current selection. */
export function nextNeedsParticipantId(
  needsIds: readonly string[],
  selectedId: string | null,
): string | null {
  if (needsIds.length === 0) return null;
  const currentIndex = selectedId !== null ? needsIds.indexOf(selectedId) : -1;
  return needsIds[(currentIndex + 1) % needsIds.length] ?? null;
}
