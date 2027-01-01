import { errorMessage } from '@dirijen/web-sdk';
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
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { QuickPromptManagerChannel } from './quick-prompt-channel.ts';
import { QuickPromptDialog } from './quick-prompt-dialog.tsx';
import {
  type ComposerSlotContext,
  DEFAULT_QUICK_PROMPTS,
  filterQuickPromptsForWorkspace,
  normalizeQuickPrompts,
  type QuickPromptItem,
  resolveStoredQuickPrompts,
} from './shared.ts';

export type { ComposerSlotContext } from './shared.ts';

const QuickPromptManagerContext = createContext<QuickPromptManagerChannel | null>(null);

export function QuickPromptManagerProvider({
  channel,
  children,
}: {
  readonly channel: QuickPromptManagerChannel;
  readonly children: ReactNode;
}) {
  return <QuickPromptManagerContext.Provider value={channel}>{children}</QuickPromptManagerContext.Provider>;
}

function useQuickPromptManagerChannel(): QuickPromptManagerChannel {
  const channel = useContext(QuickPromptManagerContext);
  if (channel === null) {
    throw new Error('QuickPromptBar must be rendered inside a quick-prompt plugin activation');
  }
  return channel;
}

export function QuickPromptBar({ context }: { readonly context: ComposerSlotContext }) {
  const sdk = usePluginSdk();
  const scope = useScope();
  const toast = useToast();
  const managerChannel = useQuickPromptManagerChannel();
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
    return managerChannel.subscribe((targetSessionId) => {
      if (targetSessionId === sessionId) setManageOpen(true);
    });
  }, [managerChannel, sessionId]);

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
            const msg = errorMessage(error, 'Failed to send quick prompt');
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
        toast.push(errorMessage(error, 'Failed to save quick prompts'), 'destructive');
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
      toast.push(errorMessage(error, 'Failed to reset quick prompts'), 'destructive');
    } finally {
      setSaving(false);
    }
  }, [resetStorage, toast]);

  return (
    <div
      data-slot="quick-prompt-bar"
      data-no-swipe="true"
      className="quick-prompt-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain scroll-fade-r scrollbar-none"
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
                'h-6 shrink-0 gap-1 rounded-md px-2 text-ui-xs font-normal text-muted-foreground shadow-none touch-or-compact:h-9 coarse:h-11',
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
            <p className="text-ui-xs text-muted-foreground">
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
              'h-6 shrink-0 rounded-md text-muted-foreground/70 touch-or-compact:h-9 coarse:h-11 hover:bg-background/80 hover:text-foreground',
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
