import { ClockCounterClockwise } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { SearchInput } from '@/components/search-input.tsx';
import { SegmentedControl } from '@/components/segmented-control.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { cn } from '@/lib/utils.ts';
import type { PromptHistoryEntry, Session } from '../../../shared/api.ts';
import type { SessionApi } from '../../lib/api.ts';
import { formatRelativeTime } from '../../lib/format.ts';

type HistoryScope = 'session' | 'workspace' | 'all';

interface PastPromptsPopoverProps {
  client: Pick<SessionApi, 'promptHistory'>;
  session: Session | undefined;
  disabled: boolean;
  onSelectPrompt: (text: string) => void;
}

export function PastPromptsPopover({ client, session, disabled, onSelectPrompt }: PastPromptsPopoverProps) {
  const [open, setOpen] = useState(false);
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        variant={open ? 'secondary' : 'ghost'}
        size="icon-sm"
        shape="pill"
        disabled={disabled}
        aria-label="Past prompts"
        title="Past prompts"
        className="border border-border/60 text-muted-foreground hover:border-border hover:text-foreground"
      >
        <ClockCounterClockwise size={14} aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-[min(24rem,calc(100vw-24px))] p-2.5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-xs font-semibold text-foreground">Past prompts</span>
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
                        onClick={() => {
                          onSelectPrompt(item.text);
                          setOpen(false);
                        }}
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
      </PopoverContent>
    </Popover>
  );
}
