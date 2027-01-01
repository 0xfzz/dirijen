import { Button, defineSurface, SearchInput } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, PuzzlePiece } from '@phosphor-icons/react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';

const NAV_KEYS = new Set(['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End']);

/** Roving-focus target for a navigation key, wrapping at both ends. */
function nextNavIndex(key: string, current: number, length: number): number {
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown' || key === 'ArrowRight') return current < 0 ? 0 : (current + 1) % length;
  return current <= 0 ? length - 1 : current - 1;
}

export const SettingsSearch = defineSurface('settingsPane.search', SettingsSearchView);

function SettingsSearchView({
  query,
  onQueryChange,
}: {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  return (
    <SearchInput
      value={query}
      onValueChange={onQueryChange}
      placeholder="Find a setting…"
      aria-label="Find a setting"
      clearLabel="Clear setting search"
      surface="control"
      size="sm"
    />
  );
}

interface SettingsNavEntry {
  readonly id: string;
  readonly layer: string | number;
  readonly spec: { readonly title: string; readonly icon?: ReactNode };
}

interface SettingsNavProps {
  readonly sections: readonly SettingsNavEntry[];
  readonly activeId: string;
  readonly phone: boolean;
  readonly visible: boolean;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly navButtonsRef: RefObject<Map<string, HTMLButtonElement>>;
  readonly onChoose: (id: string) => void;
}

export const SettingsNav = defineSurface('settingsPane.nav', SettingsNavView);

/** Settings category list: a sidebar rail on wide screens, a pushable list on phones. */
function SettingsNavView({
  sections,
  activeId,
  phone,
  visible,
  query,
  onQueryChange,
  navButtonsRef,
  onChoose,
}: SettingsNavProps) {
  const moveFocus = (event: KeyboardEvent<HTMLElement>): void => {
    if (!NAV_KEYS.has(event.key)) return;
    const buttons = sections
      .map((entry) => navButtonsRef.current.get(entry.id))
      .filter((button): button is HTMLButtonElement => button !== undefined && !button.disabled);
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    const next = buttons[nextNavIndex(event.key, current, buttons.length)];
    next?.focus();
    next?.click();
  };

  return (
    <nav
      hidden={!visible}
      aria-label="Settings categories"
      data-ui="settings-nav"
      onKeyDown={moveFocus}
      className={cn(
        'shrink-0 gap-1 border-b border-border bg-sidebar p-2.5 scrollbar-none [&::-webkit-scrollbar]:hidden compact:w-58 compact:flex-col compact:p-2.5 compact:overflow-x-hidden compact:overflow-y-auto compact:border-r compact:border-b-0',
        phone
          ? 'min-h-0 flex-1 flex-col gap-0 overflow-y-auto border-b-0 bg-transparent px-3 pt-0'
          : 'flex flex-nowrap overflow-x-auto max-compact:overflow-y-hidden max-compact:touch-pan-x max-compact:scroll-fade-r',
        visible ? 'flex' : 'hidden',
      )}
    >
      <div className="mb-1 hidden shrink-0 compact:block">
        <SettingsSearch query={query} onQueryChange={onQueryChange} />
      </div>
      {sections.map((entry) => {
        const active = activeId === entry.id;
        return (
          <Button
            key={entry.id}
            ref={(node) => {
              if (node === null) navButtonsRef.current.delete(entry.id);
              else navButtonsRef.current.set(entry.id, node);
            }}
            type="button"
            variant="nav"
            size="xs"
            data-ui={`settings-nav-${entry.id}`}
            data-layer={entry.layer}
            data-active={(active && !phone) || undefined}
            aria-current={active ? 'page' : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => onChoose(entry.id)}
            className={cn(
              'h-8 shrink-0 justify-start gap-2 rounded-md px-2 text-ui-xs font-normal data-[active]:font-medium max-compact:h-9 max-compact:text-ui-sm',
              phone &&
                'h-12 w-full gap-3 px-2.5 text-ui-md text-foreground max-compact:h-12 max-compact:text-ui-md',
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center">
              {entry.spec.icon ?? <PuzzlePiece size={16} aria-hidden="true" />}
            </span>
            <span className="truncate">{entry.spec.title}</span>
            {phone ? (
              <CaretRight size={14} aria-hidden="true" className="ml-auto text-muted-foreground" />
            ) : null}
          </Button>
        );
      })}
    </nav>
  );
}
