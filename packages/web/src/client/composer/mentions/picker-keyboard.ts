import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from 'react';

/**
 * Shared Home/End/Arrow navigation for composer picker dialogs.
 * Returns true when the key was consumed, leaving Enter to the caller's
 * selection handler.
 */
export function handlePickerNavigationKey(
  event: ReactKeyboardEvent<HTMLInputElement>,
  itemCount: number,
  setActiveIndex: Dispatch<SetStateAction<number>>,
): boolean {
  if (event.nativeEvent.isComposing) return true;
  if (itemCount === 0) return false;
  if (event.key === 'Home') {
    event.preventDefault();
    setActiveIndex(0);
    return true;
  }
  if (event.key === 'End') {
    event.preventDefault();
    setActiveIndex(itemCount - 1);
    return true;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    setActiveIndex((prev) => Math.min(itemCount - 1, prev + 1));
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    setActiveIndex((prev) => Math.max(0, prev - 1));
    return true;
  }
  return false;
}
