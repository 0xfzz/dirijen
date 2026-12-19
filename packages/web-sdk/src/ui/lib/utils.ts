// shadcn/ui's class merge helper: clsx for conditional classes, then
// tailwind-merge configured with our custom `--text-ui-*` font-size tokens so
// `text-ui-xs` never collides with text-color classes like `text-primary-foreground`.
import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: ['ui-2xs', 'ui-xs', 'ui-sm', 'ui-md', 'ui-lg', 'ui-xl', 'ui-2xl', 'ui-display', 'ui-hero'],
        },
      ],
      shadow: [
        {
          shadow: ['elev-1', 'elev-2', 'elev-3', 'elev-sheet', 'elev-panel'],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Portals rendered while a native `<dialog>.showModal()` (`data-modal-root`) is
 * open must mount inside that modal element rather than `document.body`; otherwise
 * browser modal inertness blocks clicks and focus on every menu option.
 */
export function resolvePortalContainer(anchor?: Element | null): HTMLElement {
  const modalRoot = anchor?.closest('[data-modal-root]');
  if (modalRoot instanceof HTMLElement) return modalRoot;
  return document.body;
}
