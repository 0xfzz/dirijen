import type { FocusEvent, KeyboardEvent } from 'react';

const ITEM_SELECTOR = '[data-roving-item]';

/**
 * Roving-tabindex keyboard handler for single-tab-stop vertical lists.
 * Handles ArrowDown, ArrowUp, Home, and End across `[data-roving-item]` descendants.
 */
export function handleRovingListKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const key = event.key;
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  if (items.length === 0) return;

  const target = event.target;
  const currentIdx = target instanceof HTMLElement ? items.indexOf(target) : -1;
  let nextIdx = 0;
  if (key === 'ArrowDown') {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
  } else if (key === 'ArrowUp') {
    nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
  } else if (key === 'Home') {
    nextIdx = 0;
  } else if (key === 'End') {
    nextIdx = items.length - 1;
  }

  event.preventDefault();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item !== undefined) item.tabIndex = i === nextIdx ? 0 : -1;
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
