/**
 * Merge runs of streamed deltas into one event each.
 *
 * Harnesses emit a delta per token, so a few long turns would otherwise fill a
 * session's retention with fragments. Only neighbours that project into the same
 * block are merged, and the merged event keeps the first `seq` and `at`, so
 * projected messages (and their ids) are unchanged.
 */
import {
  type DeltaStreamItem,
  isDeltaStreamItem,
  isSameDeltaBlock,
  type StreamItem,
} from '@dirijen/protocol';

export interface CompactedRun {
  /** Replacement for the first event of the run. */
  readonly item: StreamItem;
  /** `seq` of every later event folded into it, ascending. */
  readonly absorbed: readonly number[];
}

/**
 * `items` are one session's events in `seq` order. Returns only the runs that
 * actually merge something; merged text never grows past `maxChars`.
 */
export function compactDeltaRuns(items: readonly StreamItem[], maxChars: number): CompactedRun[] {
  const runs: CompactedRun[] = [];
  let head: DeltaStreamItem | undefined;
  let text = '';
  let absorbed: number[] = [];

  const close = (): void => {
    if (head !== undefined && absorbed.length > 0) {
      runs.push({ item: { ...head, event: { ...head.event, text } }, absorbed });
    }
    head = undefined;
    absorbed = [];
  };

  for (const item of items) {
    if (!isDeltaStreamItem(item)) {
      close();
    } else if (
      head !== undefined &&
      isSameDeltaBlock(head, item) &&
      text.length + item.event.text.length <= maxChars
    ) {
      text += item.event.text;
      absorbed.push(item.seq);
    } else {
      close();
      head = item;
      text = item.event.text;
    }
  }
  close();
  return runs;
}
