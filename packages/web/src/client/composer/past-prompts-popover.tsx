import type { PromptHistoryEntry, Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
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
import { useEffect, useState } from 'react';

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

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    const trimmed = query.trim();
    void client
      .promptHistory({
        ...(scope === 'session' && session ? { sessionId: session.id } : {}),
        ...(scope === 'workspace' && session ? { workspaceId: session.workspaceId } : {}),
        ...(trimmed !== '' ? { q: trimmed } : {}),
        limit: 50,
      })
      .then((list) => {
        if (live) setItems(list);
      })
      .catch(() => {
        if (live) setItems([]);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, open, query, scope, session]);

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
        placeholder="Search past prompts…"
        aria-label="Search past prompts"
        clearLabel="Clear search"
        className="h-8 text-ui-xs"
      />

      <div className="max-h-60 overflow-y-auto rounded-lg border border-border/60 bg-background/60">
        {loading ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading…</div>
        ) : items.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">
            {query.trim() !== '' ? 'No matching prompts.' : 'No past prompts recorded yet.'}
          </div>
        ) : (
          <ul className="divide-y divide-border/40">
            {items.map((item) => {
              const time = item.createdAt > 0 ? formatRelativeTime(item.createdAt) : '';
              return (
                <li key={item.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelect(item.text)}
                    className={cn(
                      'h-auto w-full flex-col items-start justify-start gap-0.5 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    )}
                  >
                    <span className="line-clamp-2 w-full text-ui-xs leading-snug text-foreground">
                      {item.text}
                    </span>
                    {time !== '' ? (
                      <span className="font-mono text-ui-2xs text-muted-foreground">{time}</span>
                    ) : null}
                  </Button>
                </li>
              );
            })}
          </ul>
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
