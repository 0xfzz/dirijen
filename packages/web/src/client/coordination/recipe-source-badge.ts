import type { RecipeSource } from '@dirijen/web-sdk';

/** Badge variant for the trust tier of a coordination recipe. */
export function sourceBadgeVariant(source: RecipeSource) {
  switch (source) {
    case 'builtin':
      return 'secondary' as const;
    case 'plugin':
      return 'info-subtle' as const;
    case 'workspace':
      return 'warning-subtle' as const;
    case 'user':
      return 'outline' as const;
  }
}
