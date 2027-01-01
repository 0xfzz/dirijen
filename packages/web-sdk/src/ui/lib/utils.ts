// shadcn/ui's class merge helper: clsx for conditional classes, then
// tailwind-merge configured with our custom `--text-ui-*` font-size tokens so
// `text-ui-xs` never collides with text-color classes like `text-primary-foreground`.

import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** Font-size utility tokens declared by `--text-ui-*` in `plugin-tokens.css`. */
export const UI_TEXT_SIZE_TOKENS = [
  'ui-2xs',
  'ui-xs',
  'ui-sm',
  'ui-md',
  'ui-lg',
  'ui-xl',
  'ui-settings',
  'ui-2xl',
  'ui-display',
  'ui-hero',
] as const;

/** Shadow utility tokens declared by `--shadow-elev-*` in `plugin-tokens.css`. */
export const UI_SHADOW_TOKENS = ['elev-1', 'elev-2', 'elev-3', 'elev-sheet', 'elev-panel'] as const;

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [...UI_TEXT_SIZE_TOKENS],
        },
      ],
      shadow: [
        {
          shadow: [...UI_SHADOW_TOKENS],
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
export function resolvePortalContainer(anchor?: Element | null): HTMLElement | undefined {
  if (typeof document === 'undefined') return undefined;
  const modalRoot = anchor?.closest('[data-modal-root]');
  if (typeof HTMLElement !== 'undefined' && modalRoot instanceof HTMLElement) return modalRoot;
  return document.body;
}
