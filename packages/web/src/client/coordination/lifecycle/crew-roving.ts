import type { FocusEvent, KeyboardEvent } from 'react';

const ITEM_SELECTOR = '[data-crew-roving-item]';

/**
 * Horizontal roving-tabindex navigation across the strip or stage controls.
 * ArrowLeft/ArrowRight wrap, Home/End jump to the ends.
 */
export function crewRovingKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  if (items.length === 0) return;
  const target = event.target;
  const focused = target instanceof HTMLElement ? target.closest<HTMLElement>(ITEM_SELECTOR) : null;
  const currentIdx = focused !== null ? items.indexOf(focused) : -1;
  let nextIdx = 0;
  if (key === 'ArrowRight') {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
  } else if (key === 'ArrowLeft') {
    nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
  } else if (key === 'Home') {
    nextIdx = 0;
  } else if (key === 'End') {
    nextIdx = items.length - 1;
  }
  event.preventDefault();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item !== undefined) item.tabIndex = index === nextIdx ? 0 : -1;
  }
  items[nextIdx]?.focus();
}

/** Keep `tabIndex=0` synced to whichever roving item currently holds focus. */
export function crewRovingFocus(event: FocusEvent<HTMLElement>): void {
  const target = event.target;
  const focused = target instanceof HTMLElement ? target.closest<HTMLElement>(ITEM_SELECTOR) : null;
  if (focused === null) return;
  const items = event.currentTarget.querySelectorAll<HTMLElement>(ITEM_SELECTOR);
  for (const item of items) {
    item.tabIndex = item === focused ? 0 : -1;
  }
}
