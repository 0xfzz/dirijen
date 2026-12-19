import type { PromptHistoryEntry, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  Overridable,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  SegmentedControl,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ClockCounterClockwise } from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';

type HistoryScope = 'session' | 'workspace' | 'all';

interface PastPromptsProps {
  client: Pick<SessionApi, 'promptHistory'>;
  session: Session | undefined;
  onSelectPrompt: (text: string) => void;
}

function PastPromptsPanel({
  client,
  session,
  open,
  showHeading = true,
  onSelect,
}: Omit<PastPromptsProps, 'onSelectPrompt'> & {
  open: boolean;
  showHeading?: boolean | undefined;
  onSelect: (text: string) => void;
}) {
  const [scope, setScope] = useState<HistoryScope>(() => (session ? 'session' : 'all'));
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<PromptHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce forces a re-fetch
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setError(null);
    const trimmed = query.trim();
    void client
      .promptHistory({
        ...(scope === 'session' && session ? { sessionId: session.id } : {}),
        ...(scope === 'workspace' && session ? { workspaceId: session.workspaceId } : {}),
        ...(trimmed !== '' ? { q: trimmed } : {}),
        limit: 50,
      })
      .then((list) => {
        if (live) {
          setItems(list);
          setActiveIndex(0);
        }
      })
      .catch((err: unknown) => {
        if (live) {
          setItems([]);
          setError(err instanceof Error ? err.message : 'Could not load past prompts.');
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, open, query, retryNonce, scope, session]);

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(Math.max(0, items.length - 1));
  }, [activeIndex, items.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll the active option into view on index/item changes
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, items]);

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' && items.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(items.length - 1, prev + 1));
      return;
    }
    if (event.key === 'ArrowUp' && items.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      const item = items[activeIndex];
      if (item !== undefined) {
        event.preventDefault();
        onSelect(item.text);
      }
    }
  };

  return (
    <div className="space-y-2">
      {showHeading || session ? (
        <div className="flex items-center justify-between gap-2">
          {showHeading ? (
            <span className="text-ui-xs font-semibold text-foreground">Past prompts</span>
          ) : null}
          {session ? (
            <SegmentedControl
              aria-label="Prompt history scope"
              value={scope}
              onValueChange={(next) => setScope(next)}
              options={[
                { value: 'session', label: 'Chat' },
                { value: 'workspace', label: 'Workspace' },
                { value: 'all', label: 'All' },
              ]}
            />
          ) : null}
        </div>
      ) : null}

      <SearchInput
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search past prompts…"
        aria-label="Search past prompts"
        aria-autocomplete="list"
        aria-controls="past-prompts-listbox"
        aria-activedescendant={
          items.length > 0 && items[activeIndex] !== undefined
            ? `past-prompt-option-${items[activeIndex].id}`
            : undefined
        }
        clearLabel="Clear search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-60 overflow-y-auto overscroll-contain rounded-lg border border-border/60 bg-background/60"
      >
        {loading ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setRetryNonce((value) => value + 1)}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : items.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">
            {query.trim() !== '' ? 'No matching prompts.' : 'No past prompts recorded yet.'}
          </div>
        ) : (
          <div
            id="past-prompts-listbox"
            role="listbox"
            aria-label="Past prompts"
            className="divide-y divide-border/40"
          >
            {items.map((item, index) => {
              const time = item.createdAt > 0 ? formatRelativeTime(item.createdAt) : '';
              const active = index === activeIndex;
              return (
                <div key={item.id}>
                  <Button
                    id={`past-prompt-option-${item.id}`}
                    type="button"
                    variant="ghost"
                    size="sm"
                    role="option"
                    aria-selected={active}
                    data-active={active ? 'true' : undefined}
                    onMouseMove={() => {
                      if (!active) setActiveIndex(index);
                    }}
                    onClick={() => onSelect(item.text)}
                    className={cn(
                      'h-auto w-full flex-col items-start justify-start gap-0.5 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                      active ? 'bg-accent/50' : '',
                    )}
                  >
                    <span className="line-clamp-2 w-full text-ui-xs leading-snug text-foreground">
                      {item.text}
                    </span>
                    {time !== '' ? (
                      <span className="font-mono text-ui-2xs text-muted-foreground">{time}</span>
                    ) : null}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function PastPromptsPopover({
  client,
  session,
  disabled,
  onSelectPrompt,
  className,
}: PastPromptsProps & {
  disabled: boolean;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant={open ? 'secondary' : 'ghost'}
        size="icon-sm"
        shape="pill"
        disabled={disabled}
        aria-label="Past prompts"
        title="Past prompts"
        className={cn('text-muted-foreground hover:text-foreground', className)}
      >
        <ClockCounterClockwise size={14} aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-[min(24rem,calc(100vw-24px))] p-2.5">
        <PastPromptsPanel
          client={client}
          session={session}
          open={open}
          onSelect={(text) => {
            onSelectPrompt(text);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export function PastPromptsDialog({
  open,
  onOpenChange,
  client,
  session,
  onSelectPrompt,
}: PastPromptsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Overridable
      id="dialog.pastPrompts"
      props={{ open, onOpenChange, client, session, onSelectPrompt }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Past prompts">
          <DialogHeader>
            <DialogTitle className="flex-1">Past prompts</DialogTitle>
            <DialogClose label="Close past prompts" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogBody>
            <PastPromptsPanel
              client={client}
              session={session}
              open={open}
              showHeading={false}
              onSelect={(text) => {
                onSelectPrompt(text);
                onOpenChange(false);
              }}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
