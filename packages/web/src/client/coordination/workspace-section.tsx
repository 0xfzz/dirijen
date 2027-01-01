/**
 * Participant workspace section: isolated worktree facts, diff access, and
 * integrate/discard confirmation with conflict preservation.
 */

import type { CoordParticipantDto, CoordWorkspaceDiffDto, CoordWorkspaceDto } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  FactList,
  InspectorSection,
  Label,
  LoadingState,
  StatusBadge,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { CaretDown, CheckCircle, GitBranch, GitDiff, WarningCircle } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';

export type IntegrateStrategy = 'merge' | 'patch' | 'cherry-pick' | 'discard';

const STRATEGY_LABEL: Readonly<Record<IntegrateStrategy, string>> = {
  merge: 'Merge',
  patch: 'Patch (3-way)',
  'cherry-pick': 'Cherry-pick',
  discard: 'Discard…',
};

export interface WorkspaceSectionProps {
  readonly participant: CoordParticipantDto;
  readonly workspace: CoordWorkspaceDto | null;
  readonly participants?: readonly CoordParticipantDto[] | undefined;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
  readonly onFetchDiff?:
    | ((participantId: string, opts?: { readonly stat?: boolean }) => Promise<CoordWorkspaceDiffDto | null>)
    | undefined;
  readonly onIntegrate: (
    strategy: IntegrateStrategy,
    opts: { readonly keepConflict?: boolean; readonly keepWorktree?: boolean; readonly dryRun?: boolean },
  ) => Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
}

export const WorkspaceSection = defineSurface('agents.workspace', WorkspaceSectionView);

function WorkspaceSectionView({
  participant,
  workspace,
  participants,
  onSelectParticipant,
  onOpenDiff,
  onFetchDiff,
  onIntegrate,
}: WorkspaceSectionProps) {
  const [dialogStrategy, setDialogStrategy] = useState<IntegrateStrategy | null>(null);
  const [keepWorktree, setKeepWorktree] = useState(false);
  const [keepConflict, setKeepConflict] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [checkingDryRun, setCheckingDryRun] = useState(false);
  const [dryRunOutcome, setDryRunOutcome] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<CoordWorkspaceDiffDto | null>(null);
  const [showFullPatch, setShowFullPatch] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const stackedFrom = useMemo(() => {
    if (workspace?.fromParticipantId === undefined || participants === undefined) return undefined;
    return participants.find((entry) => entry.id === workspace.fromParticipantId);
  }, [participants, workspace?.fromParticipantId]);

  if (workspace === null) {
    return null;
  }

  const isReadonly = workspace.mode === 'readonly';
  const active = workspace.integratedAt === null && participant.state !== 'cancelled';
  const busy = participant.state === 'running' || participant.state === 'queued';
  const disabledReason = isReadonly
    ? 'Read-only worktrees cannot be merged; you can preview diff or discard.'
    : busy
      ? 'Wait for the active turn to finish before integrating.'
      : workspace.integratedAt !== null
        ? 'This worktree has already been integrated.'
        : participant.state === 'cancelled'
          ? 'This participant was cancelled; the worktree can only be discarded.'
          : null;
  const canDiscard =
    workspace.integratedAt === null && participant.state !== 'running' && participant.state !== 'queued';

  const loadDiffPreview = async (): Promise<void> => {
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    setDiffOpen(true);
    if (onFetchDiff === undefined) return;
    setDiffLoading(true);
    setDiffError(null);
    try {
      const next = await onFetchDiff(participant.id, { stat: true });
      setDiffData(next);
    } catch (caught) {
      setDiffError(coordinationErrorCopy(caught).message);
    } finally {
      setDiffLoading(false);
    }
  };

  const runDryRunCheck = async (): Promise<void> => {
    setCheckingDryRun(true);
    setDryRunOutcome(null);
    setError(null);
    try {
      const res = await onIntegrate('merge', { dryRun: true });
      if (res.status === 'conflict') {
        setDryRunOutcome({
          ok: false,
          message: res.message?.trim() || 'Merge conflict detected in dry run.',
        });
      } else {
        setDryRunOutcome({
          ok: true,
          message: res.message?.trim() || 'Clean merge check passed — no conflicts detected.',
        });
      }
    } catch (caught) {
      setDryRunOutcome({
        ok: false,
        message: coordinationErrorCopy(caught).message,
      });
    } finally {
      setCheckingDryRun(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (dialogStrategy === null) return;
    setSubmitting(true);
    setError(null);
    setConflict(null);
    try {
      const result = await onIntegrate(dialogStrategy, {
        ...(dialogStrategy !== 'discard' && keepConflict ? { keepConflict: true } : {}),
        ...(keepWorktree ? { keepWorktree: true } : {}),
      });
      setLastResult(result.status === 'discarded' ? 'Worktree discarded.' : 'Worktree integrated.');
      setDialogStrategy(null);
    } catch (caught) {
      const message = describeError(caught);
      const code =
        typeof caught === 'object' &&
        caught !== null &&
        typeof (caught as { code?: unknown }).code === 'string'
          ? (caught as { code: string }).code
          : undefined;
      if (code === 'WORKTREE_CONFLICT' || /conflict/i.test(message)) {
        setConflict(`${coordinationErrorCopy(caught).message} Worktree preserved.`);
      } else {
        setError(coordinationErrorCopy(caught).message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const baseLabel =
    workspace.baseRef !== undefined
      ? `${workspace.baseRef} (${workspace.baseCommit.slice(0, 8)})`
      : workspace.baseCommit.slice(0, 8);
  const workspaceFacts = [
    { label: 'Branch', value: workspace.branch, copyable: true },
    { label: 'Path', value: workspace.worktreePath, copyable: true },
    {
      label: 'Base',
      value:
        workspace.integratedAt !== null
          ? `${baseLabel} · integrated ${formatRelativeTime(workspace.integratedAt)}`
          : baseLabel,
    },
  ];

  return (
    <InspectorSection title="Workspace">
      <div data-ui="coordination-workspace-section" className="space-y-2 text-ui-xs">
        <div className="flex flex-wrap items-center gap-1.5 px-0.5">
          <GitBranch size={13} className="text-muted-foreground" aria-hidden="true" />
          <span className="font-medium text-foreground">
            {isReadonly ? 'Read-only worktree' : 'Isolated worktree'}
          </span>
          <StatusBadge tone={isReadonly ? 'neutral' : active ? 'info' : 'neutral'} size="sm">
            {isReadonly
              ? 'Read-only'
              : workspace.integratedAt !== null
                ? 'Integrated'
                : participant.state === 'cancelled'
                  ? 'Discarded'
                  : 'Active worktree'}
          </StatusBadge>
          {busy ? (
            <Badge variant="outline" size="sm">
              Running
            </Badge>
          ) : null}
          {workspace.fromParticipantId !== undefined ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={onSelectParticipant === undefined}
              onClick={() => onSelectParticipant?.(workspace.fromParticipantId as string)}
              className="h-6 px-1.5 text-ui-xs touch-or-compact:min-h-9"
              title={`Stacked on ${workspace.fromParticipantId}`}
            >
              {`Stacked on ${stackedFrom?.name?.trim() || stackedFrom?.role || workspace.fromParticipantId}`}
            </Button>
          ) : null}
        </div>
        <DisplayTarget
          input={{
            id: `coord-workspace:${workspace.id}`,
            domain: 'coordination.workspace',
            kind: workspace.mode ?? 'isolated',
            surface: 'inspector',
            payload: workspace,
            context: { compact: true },
          }}
          fallback={<FactList items={workspaceFacts} density="compact" />}
        />
        {dryRunOutcome !== null ? (
          <Alert variant={dryRunOutcome.ok ? 'default' : 'destructive'} className="px-2.5 py-1.5 text-ui-xs">
            {dryRunOutcome.ok ? (
              <CheckCircle size={14} aria-hidden="true" />
            ) : (
              <WarningCircle size={13} aria-hidden="true" />
            )}
            <AlertDescription className="text-ui-xs">{dryRunOutcome.message}</AlertDescription>
          </Alert>
        ) : null}
        {lastResult !== null ? (
          <Alert variant="default" className="px-2.5 py-1.5 text-ui-xs">
            <AlertDescription className="text-ui-xs">{lastResult}</AlertDescription>
          </Alert>
        ) : null}
        {conflict !== null ? (
          <Alert variant="destructive" className="px-2.5 py-1.5 text-ui-xs">
            <WarningCircle size={14} aria-hidden="true" />
            <AlertDescription className="text-ui-xs">{conflict}</AlertDescription>
          </Alert>
        ) : null}
        {error !== null ? (
          <Alert variant="destructive" className="px-2.5 py-1.5 text-ui-xs">
            <WarningCircle size={14} aria-hidden="true" />
            <AlertDescription className="text-ui-xs">{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 px-0.5">
          {onFetchDiff !== undefined ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="touch-or-compact:min-h-9"
              onClick={() => void loadDiffPreview()}
            >
              <GitDiff size={12} aria-hidden="true" />
              <span>{diffOpen ? 'Hide diff' : 'Preview diff'}</span>
              <CaretDown
                size={10}
                aria-hidden="true"
                className={diffOpen ? 'rotate-180 transition-transform' : 'transition-transform'}
              />
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={isReadonly && !canDiscard && onOpenDiff === undefined}
                title={disabledReason ?? 'Integrate or discard this worktree'}
                className="touch-or-compact:min-h-9"
              >
                <span>{isReadonly ? 'Worktree' : 'Integrate'}</span>
                <CaretDown size={10} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              {!isReadonly ? (
                <>
                  <DropdownMenuItem
                    disabled={checkingDryRun || disabledReason !== null}
                    onSelect={() => void runDryRunCheck()}
                  >
                    <span>{checkingDryRun ? 'Checking merge…' : 'Check merge (dry run)'}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {(['merge', 'patch', 'cherry-pick'] as const).map((strategy) => (
                    <DropdownMenuItem
                      key={strategy}
                      disabled={disabledReason !== null}
                      onSelect={() => {
                        setDialogStrategy(strategy);
                        setKeepConflict(true);
                        setKeepWorktree(false);
                        setError(null);
                        setConflict(null);
                      }}
                    >
                      {STRATEGY_LABEL[strategy]}
                    </DropdownMenuItem>
                  ))}
                </>
              ) : null}
              {onOpenDiff !== undefined ? (
                <DropdownMenuItem
                  disabled={participant.sessionId === null}
                  title={
                    participant.sessionId === null
                      ? 'No child session to open'
                      : 'Open this worktree session and the git diff panel'
                  }
                  onSelect={() => onOpenDiff()}
                >
                  <span>Open diff pane</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!canDiscard}
                onSelect={() => {
                  setDialogStrategy('discard');
                  setKeepWorktree(false);
                  setKeepConflict(false);
                  setError(null);
                  setConflict(null);
                }}
              >
                {STRATEGY_LABEL.discard}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {disabledReason !== null ? (
            <span className="min-w-0 flex-1 text-ui-xs text-muted-foreground">{disabledReason}</span>
          ) : null}
        </div>
        <Collapsible open={diffOpen} onOpenChange={setDiffOpen}>
          <CollapsibleContent className="space-y-1.5 rounded-lg border border-border bg-background/60 p-2">
            {diffLoading ? (
              <LoadingState size="list" role="status" label="Loading worktree diff…" />
            ) : diffError !== null ? (
              <p className="m-0 type-caption text-destructive">{diffError}</p>
            ) : diffData === null ? (
              <p className="m-0 type-caption text-muted-foreground">No diff data available.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-ui-xs font-medium text-muted-foreground">
                    {`${diffData.untracked.length} untracked file${diffData.untracked.length === 1 ? '' : 's'}`}
                  </span>
                  {diffData.patch.trim() !== '' ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-6 px-1.5 text-ui-xs touch-or-compact:min-h-9"
                      onClick={() => setShowFullPatch((prev) => !prev)}
                    >
                      {showFullPatch ? 'Show summary' : 'Full unified patch'}
                    </Button>
                  ) : null}
                </div>
                {diffData.untracked.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {diffData.untracked.map((file: string) => (
                      <Badge key={file} variant="outline" size="sm" className="text-ui-xs" mono>
                        {file}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                <pre className="m-0 max-h-48 overflow-auto type-code whitespace-pre-wrap text-foreground/90">
                  {(showFullPatch ? diffData.patch : diffData.stat || diffData.patch).trim() ||
                    'Working tree clean (no modified tracked files).'}
                </pre>
              </>
            )}
          </CollapsibleContent>
        </Collapsible>
      </div>

      <Dialog
        open={dialogStrategy !== null}
        onOpenChange={(open) => {
          if (!open && !submitting) setDialogStrategy(null);
        }}
      >
        {dialogStrategy !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {dialogStrategy === 'discard' ? 'Discard worktree changes?' : 'Integrate worktree'}
              </DialogTitle>
              <DialogDescription>
                {dialogStrategy === 'discard'
                  ? 'Discard removes this worktree and its uncommitted changes. This cannot be undone.'
                  : `Apply this worktree to the parent folder using ${STRATEGY_LABEL[dialogStrategy]}.`}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3">
              {dialogStrategy !== 'discard' ? (
                <>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="integrate-keep-conflict"
                      checked={keepConflict}
                      onCheckedChange={setKeepConflict}
                    />
                    <Label htmlFor="integrate-keep-conflict" className="text-ui-xs font-normal">
                      Keep conflict state
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="integrate-keep-worktree"
                      checked={keepWorktree}
                      onCheckedChange={setKeepWorktree}
                    />
                    <Label htmlFor="integrate-keep-worktree" className="text-ui-xs font-normal">
                      Keep worktree after success
                    </Label>
                  </div>
                </>
              ) : null}
              {conflict !== null ? (
                <Alert variant="destructive">
                  <WarningCircle size={15} aria-hidden="true" />
                  <AlertDescription>{conflict}</AlertDescription>
                </Alert>
              ) : null}
              {error !== null ? (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={submitting}
                onClick={() => setDialogStrategy(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant={dialogStrategy === 'discard' ? 'destructive' : 'default'}
                size="xs"
                loading={submitting}
                onClick={() => void submit()}
              >
                {dialogStrategy === 'discard'
                  ? 'Discard worktree'
                  : `Integrate (${STRATEGY_LABEL[dialogStrategy]})`}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </Dialog>
    </InspectorSection>
  );
}
