import { useRef } from 'react';

/**
 * Stable string key for an ordered list of object identities, unique within
 * one hook instance. Lets hooks key effects/resource loaders on client/event
 * object changes without serializing objects or spreading deps.
 */
export function useObjectIdentityKey(...values: readonly object[]): string {
  const trackerRef = useRef<{ ids: WeakMap<object, number>; next: number } | null>(null);
  if (trackerRef.current === null) {
    trackerRef.current = { ids: new WeakMap(), next: 0 };
  }
  const tracker = trackerRef.current;
  const parts: string[] = [];
  for (const value of values) {
    let id = tracker.ids.get(value);
    if (id === undefined) {
      id = tracker.next;
      tracker.next += 1;
      tracker.ids.set(value, id);
    }
    parts.push(String(id));
  }
  return parts.join(':');
}
