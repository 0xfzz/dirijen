import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowUpRight, BookOpen, Bug, CaretRight, Compass, GitDiff } from '@phosphor-icons/react';
import type { ThreadStarterSpec } from '../thread-starters.ts';

export type StarterItem = ThreadStarterSpec;

const STARTER_ICONS: Record<string, typeof Compass> = {
  fix: Bug,
  explain: Compass,
  guide: BookOpen,
  review: GitDiff,
};

function StarterIcon({ id, size = 15 }: { readonly id: string; readonly size?: number }) {
  const Icon = STARTER_ICONS[id] ?? Compass;
  return (
    <Icon
      size={size}
      className="shrink-0 text-muted-foreground transition-colors group-hover/starter:text-foreground"
      aria-hidden="true"
    />
  );
}

export const StarterPromptStrip = defineSurface('onboarding.starters', StarterPromptStripView);

/** Shared starter surface: horizontal pills or 2x2 action cards on desktop, grouped card list on mobile. */
function StarterPromptStripView({
  starters,
  busy = false,
  onSelect,
  dataUiPrefix = 'transcript-starter',
  layout = 'pills',
  extraSlot,
  listClassName,
}: {
  readonly starters: readonly StarterItem[];
  readonly busy?: boolean | undefined;
  readonly onSelect: (prompt: string) => void;
  readonly dataUiPrefix?: string | undefined;
  readonly layout?: 'pills' | 'cards' | undefined;
  readonly extraSlot?: React.ReactNode;
  /** Lets the host place the mobile list (e.g. pin it to the bottom of a full-height home). */
  readonly listClassName?: string | undefined;
}) {
  return (
    <>
      {layout === 'cards' ? (
        <div className="hidden w-full grid-cols-2 gap-2 text-left @[520px]/thread:grid [@media(max-height:620px)]:hidden">
          {starters.map((starter) => (
            <Button
              key={starter.id}
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              data-ui={dataUiPrefix}
              data-starter-id={starter.id}
              onClick={() => onSelect(starter.prompt)}
              className="group/starter h-auto w-full items-start justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left font-normal hover:border-control-border-hover hover:bg-muted"
            >
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-subtle">
                <StarterIcon id={starter.id} size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-sm font-medium text-foreground">{starter.title}</span>
                <span className="mt-0.5 block truncate text-ui-xs text-muted-foreground">{starter.hint}</span>
              </span>
              <ArrowUpRight
                size={13}
                className="mt-1 shrink-0 text-subtle-foreground opacity-0 transition-opacity group-hover/starter:opacity-100"
                aria-hidden="true"
              />
            </Button>
          ))}
          {extraSlot}
        </div>
      ) : (
        <div className="hidden min-w-0 max-w-full flex-wrap items-center justify-center gap-2 @[520px]/thread:flex [@media(max-height:700px)]:flex [@media(max-height:700px)]:w-full [@media(max-height:700px)]:flex-nowrap [@media(max-height:700px)]:justify-start [@media(max-height:700px)]:overflow-x-auto [@media(max-height:700px)]:scrollbar-none [@media(max-height:700px)]:*:shrink-0">
          {starters.map((starter) => (
            <Button
              key={starter.id}
              type="button"
              variant="chip"
              size="sm"
              shape="pill"
              disabled={busy}
              data-ui={dataUiPrefix}
              data-starter-id={starter.id}
              onClick={() => onSelect(starter.prompt)}
              className="group/starter gap-1.5 px-3.5 text-ui-xs font-medium hover:bg-accent"
            >
              <StarterIcon id={starter.id} size={13} />
              <span>{starter.title}</span>
            </Button>
          ))}
          {extraSlot}
        </div>
      )}

      <div
        className={cn(
          'w-full space-y-2 text-left @[520px]/thread:hidden [@media(max-height:700px)]:hidden',
          listClassName,
        )}
      >
        <div className="px-3 text-ui-xs font-medium text-subtle-foreground">Suggestions</div>
        <div className="w-full overflow-hidden rounded-xl border border-border bg-card">
          {starters.map((starter) => (
            <Button
              key={starter.id}
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              data-ui={`${dataUiPrefix}-mobile`}
              data-starter-id={starter.id}
              onClick={() => onSelect(starter.prompt)}
              className="h-14 w-full justify-between gap-3 rounded-none border-b border-border-subtle px-4 text-left font-normal last:border-b-0 hover:bg-accent/50"
            >
              <StarterIcon id={starter.id} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-sm font-medium text-foreground">{starter.title}</span>
                <span className="block truncate text-ui-xs text-muted-foreground">{starter.hint}</span>
              </span>
              <CaretRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}
