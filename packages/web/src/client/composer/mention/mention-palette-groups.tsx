import { Button, defineSurface, IconButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { MentionRow } from './mention-row.tsx';
import type { MentionPalettePluginSource, MentionPaletteState } from './types.ts';

export const MentionPaletteGroups = defineSurface('composer.mentionGroups', MentionPaletteGroupsView);

function MentionPaletteGroupsView({
  palette,
  pluginSources,
}: {
  readonly palette: MentionPaletteState;
  readonly pluginSources: readonly MentionPalettePluginSource[];
}) {
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  useEffect(() => {
    if (!palette.open || palette.activeKey === null) return;
    optionRefs.current.get(palette.activeKey)?.scrollIntoView({ block: 'nearest' });
  }, [palette.open, palette.activeKey]);

  if (!palette.open) return null;

  const sourceById = new Map(pluginSources.map((source) => [source.id, source]));
  return (
    <>
      {palette.groups.map((group) => {
        const groupLabelId = `mention-group-${group.id}`;
        return (
          // biome-ignore lint/a11y/useSemanticElements: role="group" is required inside role="listbox" instead of <fieldset>
          <div
            key={group.id}
            role="group"
            aria-labelledby={groupLabelId}
            className="mb-1 flex min-w-0 flex-col gap-1 last:mb-0"
          >
            <div
              id={groupLabelId}
              className="flex h-4 items-center justify-between gap-2 px-2 text-ui-xs font-normal text-muted-foreground"
            >
              <span className="truncate">
                {group.label}
                <span className="ml-1.5 font-normal text-muted-foreground/80">{group.hint}</span>
              </span>
              {group.footerHint !== undefined ? (
                <span className="shrink-0 font-normal text-muted-foreground/75">{group.footerHint}</span>
              ) : null}
            </div>
            {group.entries.map((entry) => {
              const selected = entry.key === palette.activeKey;
              const plugin = entry.plugin;
              const pluginSource = plugin === undefined ? undefined : sourceById.get(plugin.sourceId);
              const isDirectoryEntry = entry.item.kind === 'file' && entry.item.file.kind === 'directory';
              const rowContent =
                plugin !== undefined && pluginSource !== undefined ? (
                  pluginSource.renderItem !== undefined ? (
                    pluginSource.renderItem(plugin.raw)
                  ) : (
                    plugin.provider.renderItem(plugin.raw)
                  )
                ) : (
                  <MentionRow entry={entry} />
                );
              const rowButton = (
                <Button
                  key={isDirectoryEntry ? undefined : entry.key}
                  ref={(el) => {
                    if (el !== null) optionRefs.current.set(entry.key, el);
                    else optionRefs.current.delete(entry.key);
                  }}
                  id={`mention-opt-${entry.key}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  aria-disabled={entry.disabled || undefined}
                  variant="ghost"
                  size="sm"
                  disabled={entry.disabled}
                  onPointerDown={(event) => {
                    event.preventDefault();
                  }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={() => palette.accept(entry)}
                  onMouseMove={() => {
                    if (!selected) palette.setActiveKey(entry.key);
                  }}
                  data-mention-kind={isDirectoryEntry ? 'directory' : entry.item.kind}
                  data-mention-source={entry.sourceId}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2.5 rounded-lg px-2 py-1.5 text-left text-ui-xs',
                    selected ? 'bg-secondary font-medium text-foreground' : 'font-normal hover:bg-accent/60',
                    entry.disabled ? 'opacity-55' : '',
                    isDirectoryEntry ? 'min-w-0 flex-1 bg-transparent hover:bg-transparent' : '',
                  )}
                >
                  {rowContent}
                </Button>
              );
              if (!isDirectoryEntry) {
                return rowButton;
              }
              return (
                <div
                  key={entry.key}
                  className={cn(
                    'group/dir flex items-center gap-0.5 rounded-lg pr-1',
                    selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  )}
                >
                  {rowButton}
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    label={`Browse ${entry.item.kind === 'file' ? entry.item.file.name : 'folder'} folder`}
                    disabled={entry.disabled}
                    onPointerDown={(event) => {
                      event.preventDefault();
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => palette.drillIntoDirectory(entry)}
                    className="size-6 shrink-0 text-muted-foreground opacity-45 transition-opacity group-hover/dir:opacity-100 group-focus-within/dir:opacity-100 focus-visible:opacity-100 touch-or-compact:size-11 hover:text-foreground"
                  >
                    <CaretRight size={12} aria-hidden="true" />
                  </IconButton>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
