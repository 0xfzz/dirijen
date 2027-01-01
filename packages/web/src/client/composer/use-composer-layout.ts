/**
 * Chooses the single-row Pill or the stacked card for the composer body.
 * The design keeps the desktop Pill for an empty draft even while focused (chat
 * autofocuses), and stacks once there is text or an attachment. Compact and touch
 * surfaces always keep the 2-row card (FigCraft Mobile / Composer).
 */
export function composerUsesPill({
  touchOrCompact,
  hasContent,
  draftCount,
}: {
  readonly touchOrCompact: boolean;
  readonly hasContent: boolean;
  readonly draftCount: number;
}): boolean {
  return !touchOrCompact && !hasContent && draftCount === 0;
}
