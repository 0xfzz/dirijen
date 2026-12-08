import type { Session } from '@dirijen/web-sdk';
import { Button, Tooltip, TooltipContent, TooltipTrigger, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { PaperPlaneTilt, Plus } from '@phosphor-icons/react';
import { type MouseEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { fetchQuickPrompts, getQuickPromptHost, resetQuickPrompts, saveQuickPrompts } from './host.ts';
import { QuickPromptDialog } from './quick-prompt-dialog.tsx';
import {
  DEFAULT_QUICK_PROMPTS,
  filterQuickPromptsForWorkspace,
  PLUGIN_ID,
  type QuickPromptItem,
  type QuickPromptListResponse,
} from './shared.ts';

export interface ComposerSlotContext {
  readonly sessionId?: string;
  readonly session?: Session;
  readonly busy?: boolean;
}

export function QuickPromptBar({ context }: { readonly context: ComposerSlotContext }) {
  const toast = useToast();
  const [items, setItems] = useState<readonly QuickPromptItem[]>(DEFAULT_QUICK_PROMPTS);
  const [manageOpen, setManageOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const sessionId = context.sessionId ?? context.session?.id;
  const workspaceId = context.session?.workspaceId;
  const busy = context.busy === true;

  useEffect(() => {
    let active = true;
    void fetchQuickPrompts()
      .then((res) => {
        if (active) setItems(res.items);
      })
      .catch(() => {
        // Keep defaults on transient fetch errors.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const sdk = getQuickPromptHost();
    if (!sdk?.events) return;
    return sdk.events.subscribe((streamItem) => {
      if (streamItem.stream !== 'plugin') return;
      if (streamItem.pluginId !== PLUGIN_ID || streamItem.event.type !== 'prompts.updated') return;
      const data = streamItem.event.data as QuickPromptListResponse | undefined;
      if (data && Array.isArray(data.items)) {
        setItems(data.items);
      }
    });
  }, []);

  const visibleItems = useMemo(
    () => filterQuickPromptsForWorkspace(items, workspaceId),
    [items, workspaceId],
  );

  const applyPrompt = useCallback(
    (item: QuickPromptItem, event: MouseEvent<HTMLButtonElement>): void => {
      const sdk = getQuickPromptHost();
      if (!sdk) return;

      const mode = event.shiftKey
        ? 'send'
        : event.altKey
          ? 'append'
          : item.action === 'send'
            ? 'send'
            : 'replace';

      const handled = sdk.composer.loadPrompt(item.prompt, {
        mode,
        onBusy: busy ? 'queue' : undefined,
      });

      if (!handled && mode === 'send' && sessionId !== undefined && sdk.api) {
        void sdk.api
          .call('POST', `/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            text: item.prompt,
            ...(busy ? { onBusy: 'queue' } : {}),
          })
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : 'Failed to send quick prompt';
            toast.push(msg, 'destructive');
          });
      }
    },
    [busy, sessionId, toast],
  );

  const handleSaveAll = useCallback(
    async (nextItems: readonly QuickPromptItem[]): Promise<void> => {
      setSaving(true);
      try {
        const res = await saveQuickPrompts(nextItems);
        setItems(res.items);
      } catch (error: unknown) {
        toast.push(error instanceof Error ? error.message : 'Failed to save quick prompts', 'destructive');
      } finally {
        setSaving(false);
      }
    },
    [toast],
  );

  const handleReset = useCallback(async (): Promise<void> => {
    setSaving(true);
    try {
      const res = await resetQuickPrompts();
      setItems(res.items);
      toast.push('Restored default quick prompts.', 'info');
    } catch (error: unknown) {
      toast.push(error instanceof Error ? error.message : 'Failed to reset quick prompts', 'destructive');
    } finally {
      setSaving(false);
    }
  }, [toast]);

  return (
    <div
      data-slot="quick-prompt-bar"
      className="quick-prompt-strip mb-1.5 flex items-center gap-1.5 overflow-x-auto px-0.5"
    >
      {visibleItems.map((item) => (
        <Tooltip key={item.id}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={(event) => applyPrompt(item, event)}
              className={cn(
                'h-7 shrink-0 gap-1.5 rounded-lg border-control-border bg-card/85 px-2.5 text-ui-xs font-normal text-muted-foreground shadow-none',
                'hover:border-control-border-hover hover:bg-card hover:text-foreground',
              )}
            >
              {item.action === 'send' ? (
                <PaperPlaneTilt size={11} className="shrink-0 text-muted-foreground/80" aria-hidden="true" />
              ) : null}
              <span className="max-w-44 truncate">{item.label}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-72 space-y-1">
            <p className="line-clamp-3 text-ui-xs">{item.prompt}</p>
            <p className="text-ui-2xs text-muted-foreground">
              {item.action === 'send'
                ? 'Click to send · Alt+click to append'
                : 'Click to insert · Shift+click to send · Alt+click to append'}
            </p>
          </TooltipContent>
        </Tooltip>
      ))}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Configure quick prompts"
            onClick={() => setManageOpen(true)}
            className={cn(
              'h-7 shrink-0 rounded-lg text-muted-foreground/70 hover:bg-card/80 hover:text-foreground',
              visibleItems.length === 0 ? 'gap-1 border border-dashed border-border/80 px-2' : 'w-7 px-0',
            )}
          >
            <Plus size={12} weight="bold" aria-hidden="true" />
            {visibleItems.length === 0 ? <span className="text-ui-xs">Quick prompt</span> : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">Manage quick prompts</TooltipContent>
      </Tooltip>

      <QuickPromptDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        items={items}
        workspaceId={workspaceId}
        busySaving={saving}
        onSaveAll={handleSaveAll}
        onReset={handleReset}
      />
    </div>
  );
}
