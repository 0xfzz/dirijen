import type { AdapterInfo, PromptReference, Session } from '@dirijen/web-sdk';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { ModeDialog } from '../../thread/controls/mode-control.tsx';
import { SessionDetailsSections } from '../../thread/controls/session-details-sections.tsx';
import { useQuotaSnapshot } from '../../thread/controls/use-quota-snapshot.ts';
import type { SessionPromptReference } from '../completion-logic.ts';
import { DelegateSessionDialog } from '../delegate-session-dialog.tsx';
import { PluginMentionDialog } from '../mentions/plugin-mention-dialog.tsx';
import { RecipeMentionDialog } from '../mentions/recipe-mention-dialog.tsx';
import { PastPromptsDialog } from '../past-prompts-popover.tsx';
import { SessionMentionDialog } from '../session-mention-dialog.tsx';
import { SpawnAgentDialog } from '../spawn-agent-dialog.tsx';
import type { ComposerToolbarSessionContext } from './types.ts';

export type ToolbarDialogId =
  | 'spawn'
  | 'delegate'
  | 'session'
  | 'plugin'
  | 'recipe'
  | 'prompts'
  | 'mode'
  | 'details';

const SessionDetailsDialogSurface = defineSurface('composer.sessionDetails', SessionDetailsDialog);

export function ComposerToolbarDialogs({
  client,
  session,
  adapter,
  openDialog,
  onOpenDialogChange,
  hasDetailsIssue = false,
  onAddReference,
  onSelectSessionReference,
  onSelectPastPrompt,
  onOpenCatalog,
}: {
  readonly client: ComposerToolbarSessionContext['client'];
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly openDialog: ToolbarDialogId | null;
  readonly onOpenDialogChange: (next: ToolbarDialogId | null) => void;
  readonly hasDetailsIssue?: boolean | undefined;
  readonly onAddReference?: ((reference: PromptReference) => void) | undefined;
  readonly onSelectSessionReference?: ((reference: SessionPromptReference) => void) | undefined;
  readonly onSelectPastPrompt: (text: string) => void;
  readonly onOpenCatalog?: (() => void) | undefined;
}) {
  const bind = (id: ToolbarDialogId) => ({
    open: openDialog === id,
    onOpenChange: (open: boolean) => onOpenDialogChange(open ? id : null),
  });
  return (
    <>
      <SpawnAgentDialog
        {...bind('spawn')}
        client={client}
        cwd={session.cwd}
        onAddReference={(reference) => onAddReference?.(reference)}
        {...(onOpenCatalog !== undefined ? { onOpenCatalog } : {})}
      />
      <DelegateSessionDialog
        {...bind('delegate')}
        client={client}
        activeSession={session}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <SessionMentionDialog
        {...bind('session')}
        client={client}
        activeSession={session}
        onSelectSession={(reference) => onSelectSessionReference?.(reference)}
      />
      <PluginMentionDialog
        {...bind('plugin')}
        client={client}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <RecipeMentionDialog
        {...bind('recipe')}
        client={client}
        cwd={session.cwd}
        onAddReference={(reference) => onAddReference?.(reference)}
      />
      <PastPromptsDialog
        {...bind('prompts')}
        client={client}
        session={session}
        onSelectPrompt={onSelectPastPrompt}
      />
      <ModeDialog {...bind('mode')} client={client} session={session} adapter={adapter} />
      <SessionDetailsDialogSurface
        {...bind('details')}
        client={client}
        session={session}
        adapter={adapter}
        hasIssue={hasDetailsIssue}
      />
    </>
  );
}

function SessionDetailsDialog({
  open,
  onOpenChange,
  client,
  session,
  adapter,
}: Pick<ComposerToolbarSessionContext, 'client' | 'adapter'> & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly session: Session;
  /** Read by plugin overrides; the dialog itself does not show it. */
  readonly hasIssue?: boolean | undefined;
}) {
  const quota = useQuotaSnapshot(client, session.adapterId, open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="Session details">
      <DialogHeader>
        <HarnessGlyph adapterId={session.adapterId} size={15} className="shrink-0" />
        <DialogTitle className="flex-1">Session details</DialogTitle>
        <span className="truncate text-ui-xs text-muted-foreground">
          {adapter?.name ?? session.adapterId}
        </span>
        <DialogClose label="Close session details" onClick={() => onOpenChange(false)} />
      </DialogHeader>
      <DialogBody data-ui="composer-details-panel" className="space-y-2.5">
        <SessionDetailsSections
          client={client}
          session={session}
          adapter={adapter}
          fetchedQuota={quota.quota}
          quotaLoading={quota.loading}
          quotaError={quota.error}
          onRetryQuota={quota.retry}
        />
      </DialogBody>
    </Dialog>
  );
}
