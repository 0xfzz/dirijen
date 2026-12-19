import type { Session } from '@dirijen/web-sdk';
import type { HostStoreSnapshot } from '@dirijen/web-sdk/client';
import {
  useHostStore,
  usePluginSdk,
  usePluginStorage,
  useScope,
} from '@dirijen/web-sdk/client/plugins/react';
import { Button, Tooltip, TooltipContent, TooltipTrigger, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { PaperPlaneTilt, Plus } from '@phosphor-icons/react';
import { type MouseEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { QuickPromptDialog } from './quick-prompt-dialog.tsx';
import {
  DEFAULT_QUICK_PROMPTS,
  filterQuickPromptsForWorkspace,
  normalizeQuickPrompts,
  type QuickPromptItem,
  resolveStoredQuickPrompts,
} from './shared.ts';

export interface ComposerSlotContext {
  readonly sessionId?: string;
  readonly session?: Session;
  readonly busy?: boolean;
  readonly workspaceId?: string;
  readonly surface?: string;
}

const manageDialogListeners = new Set<(sessionId: string | undefined) => void>();

export function openQuickPromptManager(sessionId?: string): void {
  for (const listener of manageDialogListeners) {
    listener(sessionId);
  }
}

export function QuickPromptBar({ context }: { readonly context: ComposerSlotContext }) {
  const sdk = usePluginSdk();
  const scope = useScope();
  const toast = useToast();
  const sessionId = context.sessionId ?? context.session?.id ?? scope.sessionId;
  const storeSession = useHostStore(
    useCallback(
      (state: HostStoreSnapshot) => state.sessions.find((candidate) => candidate.id === sessionId),
      [sessionId],
    ),
  );
  const workspaceId =
    context.workspaceId ?? context.session?.workspaceId ?? storeSession?.workspaceId ?? scope.workspaceId;
  const busy = context.busy === true;

  const [storedItems, setItems, { remove: resetStorage }] = usePluginStorage<readonly QuickPromptItem[]>(
    'prompts',
    {
      scope: 'global',
      defaultValue: DEFAULT_QUICK_PROMPTS,
      normalize: resolveStoredQuickPrompts,
    },
  );
  const items = useMemo(() => resolveStoredQuickPrompts(storedItems) ?? DEFAULT_QUICK_PROMPTS, [storedItems]);
  const [manageOpen, setManageOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // Exact match, not "undefined means everyone": a command run from one pane must
    // not pop a dialog in every other mounted pane.
    const onOpen = (targetSessionId: string | undefined): void => {
      if (targetSessionId === sessionId) setManageOpen(true);
    };
    manageDialogListeners.add(onOpen);
    return () => {
      manageDialogListeners.delete(onOpen);
    };
  }, [sessionId]);

  const visibleItems = useMemo(
    () => filterQuickPromptsForWorkspace(items, workspaceId),
    [items, workspaceId],
  );

  const applyPrompt = useCallback(
    (item: QuickPromptItem, event: MouseEvent<HTMLButtonElement>): void => {
      const mode = event.shiftKey
        ? 'send'
        : event.altKey
          ? 'append'
          : item.action === 'send'
            ? 'send'
            : 'replace';

      const targetScope = sessionId !== undefined ? { ...scope, sessionId } : scope;
      const handled = sdk.composer.loadPrompt(item.prompt, {
        mode,
        scope: targetScope,
        ...(busy ? { onBusy: 'queue' as const } : {}),
      });

      if (!handled && mode === 'send' && sessionId !== undefined && sdk.client?.sessions) {
        void sdk.client.sessions
          .prompt(sessionId, {
            text: item.prompt,
            ...(busy ? { onBusy: 'queue' } : {}),
          })
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : 'Failed to send quick prompt';
            toast.push(msg, 'destructive');
          });
      }
    },
    [busy, scope, sdk, sessionId, toast],
  );

  const handleSaveAll = useCallback(
    async (nextItems: readonly QuickPromptItem[]): Promise<void> => {
      setSaving(true);
      try {
        await setItems(normalizeQuickPrompts(nextItems));
      } catch (error: unknown) {
        toast.push(error instanceof Error ? error.message : 'Failed to save quick prompts', 'destructive');
      } finally {
        setSaving(false);
      }
    },
    [setItems, toast],
  );

  const handleReset = useCallback(async (): Promise<void> => {
    setSaving(true);
    try {
      await resetStorage();
      toast.push('Restored default quick prompts.', 'info');
    } catch (error: unknown) {
      toast.push(error instanceof Error ? error.message : 'Failed to reset quick prompts', 'destructive');
    } finally {
      setSaving(false);
    }
  }, [resetStorage, toast]);

  return (
    <div
      data-slot="quick-prompt-bar"
      data-no-swipe="true"
      className="quick-prompt-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain [mask-image:linear-gradient(to_right,black_calc(100%-0.75rem),transparent)] [scrollbar-width:none]"
    >
      {visibleItems.map((item) => (
        <Tooltip key={item.id}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={(event) => applyPrompt(item, event)}
              className={cn(
                'h-6 shrink-0 gap-1 rounded-md px-2 text-ui-xs font-normal text-muted-foreground shadow-none touch-or-compact:h-8',
                'hover:bg-background/80 hover:text-foreground',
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
              'h-6 shrink-0 rounded-md text-muted-foreground/70 touch-or-compact:h-8 hover:bg-background/80 hover:text-foreground',
              visibleItems.length === 0 ? 'gap-1 px-2' : 'w-6 px-0 touch-or-compact:w-8',
            )}
          >
            <Plus size={12} aria-hidden="true" />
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
