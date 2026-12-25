/**
 * Canonical compaction-summary text marker used by transcript IR and recall
 * compaction detection.
 */
const COMPACT_SUMMARY_RE = /^\[compact summary\b/;

export function isCompactSummaryText(text: string): boolean {
  return COMPACT_SUMMARY_RE.test(text.trim());
}
