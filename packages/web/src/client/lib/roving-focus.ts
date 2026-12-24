import type { FocusEvent, KeyboardEvent } from 'react';
import { nextRovingIndex, rovingTabIndexes } from './roving-focus-logic.ts';

const ITEM_SELECTOR = '[data-roving-item]';

/**
 * Roving-tabindex keyboard handler for single-tab-stop vertical lists.
 * Handles ArrowDown, ArrowUp, Home, and End across `[data-roving-item]` descendants.
 */
export function handleRovingListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  const target = event.target;
  const currentIdx = target instanceof HTMLElement ? items.indexOf(target) : -1;
  const nextIdx = nextRovingIndex(items.length, currentIdx, event.key);
  if (nextIdx === null) return;

  event.preventDefault();
  const tabIndexes = rovingTabIndexes(items.length, nextIdx);
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item !== undefined) item.tabIndex = tabIndexes[i] ?? -1;
  }
  items[nextIdx]?.focus();
}

/** Keep `tabIndex=0` synchronized to whichever `[data-roving-item]` currently holds focus. */
export function handleRovingItemFocus(event: FocusEvent<HTMLElement>): void {
  const container = event.currentTarget.closest('[data-roving-list]');
  if (container === null) return;
  const items = container.querySelectorAll<HTMLElement>(ITEM_SELECTOR);
  for (const item of items) {
    item.tabIndex = item === event.currentTarget ? 0 : -1;
  }
}
