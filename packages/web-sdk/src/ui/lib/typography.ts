/**
 * Semantic typography roles — the shared vocabulary for text styling across
 * host UI, shared primitives, and plugins.
 *
 * The role utilities live in `globals.css` and `plugin-tokens.css`; this
 * registry exposes their stable class names. Families are limited to
 * `--ui-font-sans` and `--ui-font-mono`; roles own size, weight, leading,
 * tracking, and case so feature code never composes ad-hoc typography stacks.
 * Only the `code*` roles are monospace: they are for code and shell text.
 */
export const TYPOGRAPHY_ROLES = {
  hero: 'type-hero',
  display: 'type-display',
  'display-compact': 'type-display-compact',
  'page-title': 'type-page-title',
  'dialog-title': 'type-dialog-title',
  'settings-title': 'type-settings-title',
  'section-title': 'type-section-title',
  'section-title-compact': 'type-section-title-compact',
  body: 'type-body',
  'body-secondary': 'type-body-secondary',
  caption: 'type-caption',
  'dialog-description': 'type-dialog-description',
  'alert-feedback': 'type-alert-feedback',
  label: 'type-label',
  control: 'type-control',
  'control-compact': 'type-control-compact',
  'control-touch': 'type-control-touch',
  'control-input': 'type-control-input',
  'control-input-compact': 'type-control-input-compact',
  'control-input-touch': 'type-control-input-touch',
  badge: 'type-badge',
  overline: 'type-overline',
  code: 'type-code',
  'code-prose': 'type-code-prose',
  'code-inline': 'type-code-inline',
  identifier: 'type-identifier',
  kbd: 'type-kbd',
  'dense-table': 'type-dense-table',
} as const;

export type TypographyRole = keyof typeof TYPOGRAPHY_ROLES;

/** Resolve a semantic typography role to its static utility class name. */
export function typographyClass(role: TypographyRole): string {
  return TYPOGRAPHY_ROLES[role];
}
