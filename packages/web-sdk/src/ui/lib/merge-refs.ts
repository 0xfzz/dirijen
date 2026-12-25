// Merge caller-supplied refs with an internal ref without clobbering either.
// JSX `{...props}` after `ref={internalRef}` silently discards the internal ref
// when a consumer forwards one, breaking effects like `indeterminate` or
// `dialog.showModal()`.

import type * as React from 'react';

/** Assigns a value to a callback ref or mutable object ref. */
export function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref !== null && ref !== undefined) {
    (ref as React.MutableRefObject<T | null>).current = value;
  }
}

/** Returns a stable-enough callback ref that forwards its value to every ref. */
export function mergeRefs<T>(...refs: ReadonlyArray<React.Ref<T> | undefined>): React.RefCallback<T> {
  return (value: T | null) => {
    for (const ref of refs) assignRef(ref, value);
  };
}
