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
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
