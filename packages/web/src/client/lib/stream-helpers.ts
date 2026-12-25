/**
 * Shared live-stream and log helpers: a bounded/deduped stream hook, a
 * WeakMap-cached JSON stringifier, event summaries, and clock formatting.
 *
 * Promoted out of `panels/logs-helpers.ts` so coordination views and other
 * bounded live streams reuse the same implementation.
 */
import type { StreamItem } from '@dirijen/web-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';

export const DEFAULT_CAPPED_STREAM_ITEMS = 500;

export function formatClock(ts: number): string {
  const date = new Date(ts);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

const serializedObjectCache = new WeakMap<object, string>();
const eventSummaryCache = new WeakMap<object, string>();

export function stringifyWeakCached(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return String(value);
    }
  }
  const cached = serializedObjectCache.get(value);
  if (cached !== undefined) return cached;
  let text: string;
  try {
    text = JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  serializedObjectCache.set(value, text);
  return text;
}

/** Back-compat internal name; canonical helper is `stringifyWeakCached`. */
export const stringifyCached = stringifyWeakCached;

export function formatEventSummary(item: StreamItem): string {
  const eventObject = item.event as object;
  if (eventObject === null || typeof eventObject !== 'object') {
    return item.stream;
  }
  const cached = eventSummaryCache.get(eventObject);
  if (cached !== undefined) return cached;
  const evt: Record<string, unknown> = { ...item.event };
  const type = typeof evt['type'] === 'string' ? evt['type'] : item.stream;
  const { type: _ignored, ...rest } = evt;
  const keys = Object.keys(rest);
  const summary = keys.length === 0 ? type : `${type} ${stringifyWeakCached(rest)}`;
  eventSummaryCache.set(eventObject, summary);
  return summary;
}

/** Append one item to a bounded newest-window list. Pure and deterministic. */
export function appendCapped<T>(current: readonly T[], item: T, maxItems: number): readonly T[] {
  if (!(maxItems > 0)) return [];
  const next = [...current, item];
  return next.length > maxItems ? next.slice(next.length - maxItems) : next;
}

export interface CappedStreamSource {
  close(): void;
}

export interface CappedStreamOptions<T> {
  readonly active: boolean;
  readonly maxItems?: number | undefined;
  /** Stable stream opener; invoked only while active. */
  readonly open: (emit: (item: T) => void) => CappedStreamSource;
  /** Optional dedupe key per item (e.g. log id or event seq). */
  readonly keyOf?: ((item: T) => string | number) | undefined;
}

export interface CappedStream<T> {
  readonly items: readonly T[];
  readonly clear: () => void;
}

/**
 * One owner for a live, bounded, deduped stream (logs or core events).
 * Re-activating the hook resets the list and reopens the stream; unmount or
 * deactivation closes the previous stream.
 */
export function useCappedStream<T>({
  active,
  maxItems = DEFAULT_CAPPED_STREAM_ITEMS,
  open,
  keyOf,
}: CappedStreamOptions<T>): CappedStream<T> {
  const [items, setItems] = useState<readonly T[]>([]);
  const maxItemsRef = useRef(maxItems);
  maxItemsRef.current = maxItems;
  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;

  useEffect(() => {
    if (!active) return;
    setItems([]);
    const seen = new Set<string | number>();
    const stream = open((item) => {
      const keyFor = keyOfRef.current;
      if (keyFor !== undefined) {
        const key = keyFor(item);
        if (seen.has(key)) return;
        seen.add(key);
      }
      setItems((current) => appendCapped(current, item, maxItemsRef.current));
    });
    return () => {
      stream.close();
    };
  }, [active, open]);

  const clear = useCallback(() => setItems([]), []);
  return { items, clear };
}
