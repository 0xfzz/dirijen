import { type RefObject, useEffect } from 'react';

const INTERACTIVE_SELECTOR =
  'a,button,input,textarea,select,summary,[role="button"],[role="menuitem"],[contenteditable="true"]';

/**
 * Touch has no hover, so a tap on a message toggles its action row. Taps on
 * controls and text selections belong to those controls, not the reveal.
 */
function tapRevealsActions(event: Event): boolean {
  if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR) !== null) return false;
  return !window.getSelection()?.toString();
}

/**
 * Attaches the tap-to-reveal listener natively: the row is not a keyboard
 * target, and keyboard users reach the message actions as focusable buttons.
 */
export function useTapToReveal(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  onReveal: () => void,
): void {
  useEffect(() => {
    const node = ref.current;
    if (node === null || !enabled) return;
    const handleClick = (event: Event): void => {
      if (tapRevealsActions(event)) onReveal();
    };
    node.addEventListener('click', handleClick);
    return () => node.removeEventListener('click', handleClick);
  }, [ref, enabled, onReveal]);
}
