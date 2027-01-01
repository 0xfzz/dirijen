/**
 * Grouped `@` mention palette built on the declarative mention-source registry.
 *
 * The built-in `@` palette is workspace files and folders only. Plugin
 * completion providers that match the same `@` query render as additional
 * groups after the built-ins. Accepting a row only edits the draft and
 * registers a reference — it never spawns or attaches.
 */

import { Button, defineSurface, Kbd, Spinner } from '@dirijen/web-sdk/ui';
import { At } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { MentionPaletteGroups } from './mention/mention-palette-groups.tsx';
import type { MentionPalettePluginSource, MentionPaletteState } from './mention/types.ts';

export type {
  MentionPaletteEntry,
  MentionPaletteGroup,
  MentionPalettePluginSource,
  MentionPaletteState,
  MentionPluginProvider,
} from './mention/types.ts';
export { useMentionPalette } from './mention/use-mention-palette.ts';

export const MentionPalette = defineSurface('composer.mentionPalette', MentionPaletteView);

function MentionPaletteView({
  palette,
  pluginSources = [],
  maxHeightPx,
}: {
  readonly palette: MentionPaletteState;
  readonly pluginSources?: readonly MentionPalettePluginSource[] | undefined;
  readonly maxHeightPx?: number | undefined;
}) {
  if (!palette.open) return null;
  const hasNonFileEntries = palette.groups.some(
    (group) => group.id !== 'files' || group.entries.some((entry) => entry.item.kind !== 'file'),
  );
  const ariaLabel = hasNonFileEntries ? 'Mentions' : 'Workspace files';
  const headerLabel = hasNonFileEntries ? 'Files & mentions' : 'Files & folders';
  const emptyCopy = hasNonFileEntries ? 'No matching mentions.' : 'No matching files or folders.';
  const maxHeightStyle = {
    '--mention-max-h':
      maxHeightPx !== undefined
        ? `${maxHeightPx}px`
        : 'min(22rem, calc(var(--app-viewport-height, 100dvh) - 9rem))',
  } as CSSProperties;

  return (
    <div
      id="composer-mention-listbox"
      role="listbox"
      aria-label={ariaLabel}
      data-query={palette.query}
      data-ui="composer-mention-palette"
      style={maxHeightStyle}
      className="mb-2 max-h-(--mention-max-h) w-72 max-w-full overflow-y-auto overscroll-contain rounded-2xl border border-control-border bg-popover p-3 text-popover-foreground shadow-elev-3"
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs font-medium text-muted-foreground">
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <At size={12} aria-hidden="true" />
          <span>{headerLabel}</span>
        </span>
        {palette.loading ? (
          <Spinner size={12} className="shrink-0" />
        ) : (
          <span className="flex items-center gap-1 text-ui-xs touch-or-compact:hidden">
            <Kbd>↑↓</Kbd>
            <Kbd>Enter</Kbd>
            <Kbd>Esc</Kbd>
          </span>
        )}
      </div>

      {palette.errors.map((error) => (
        <div
          key={error.sourceId}
          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-ui-xs"
        >
          <span className="truncate text-destructive">{error.message}</span>
          <Button type="button" size="xs" variant="outline" onClick={palette.retry}>
            Retry
          </Button>
        </div>
      ))}

      <MentionPaletteGroups palette={palette} pluginSources={pluginSources} />

      {!palette.loading && palette.entries.length === 0 && palette.errors.length === 0 ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-ui-xs text-muted-foreground">
          <span>{emptyCopy}</span>
        </div>
      ) : null}
    </div>
  );
}
