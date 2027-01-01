import type { FsDirsResponse, Workspace } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  FolderBrowser,
  IconButton,
  Input,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@dirijen/web-sdk/ui';
import { folderName, shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  CaretDown,
  CaretRight,
  FolderOpen,
  FolderPlus,
  Folders,
  GitBranch,
  X,
} from '@phosphor-icons/react';
import { lazy, type RefObject, Suspense, useState } from 'react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import type { ApprovalControl, HarnessSummary } from './compact-setup-summary.ts';

// The phone setup sheet loads with its first visit.
const LazySetupSheet = lazy(() =>
  import('../../shell/setup-sheet.tsx').then((mod) => ({ default: mod.SetupSheet })),
);

export interface WorkspaceTargetController {
  readonly list: readonly Workspace[];
  readonly selectedId: string;
  readonly selected: Workspace | undefined;
  readonly creating: boolean;
  readonly newName: string;
  readonly error: string | null;
  readonly popoverOpen: boolean;
  readonly nameInputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly onPopoverOpenChange: (open: boolean) => void;
  readonly onChoose: (nextId: string) => void;
  readonly onToggleCreate: (creating: boolean) => void;
  readonly onNewNameChange: (name: string) => void;
  readonly onBlur: () => void;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
}

export interface FolderTargetController {
  readonly choices: readonly string[];
  readonly cwd: string;
  readonly serverCwd: string;
  readonly error: string | null;
  readonly popoverOpen: boolean;
  readonly browserOpen: boolean;
  readonly cwdInputRef?: RefObject<HTMLInputElement | null> | undefined;
  readonly loadDirs: (path?: string) => Promise<FsDirsResponse>;
  readonly createDir: (parent: string, name: string) => Promise<FsDirsResponse>;
  readonly onPopoverOpenChange: (open: boolean) => void;
  readonly onBrowserOpenChange: (open: boolean) => void;
  readonly onCwdChange: (nextCwd: string) => void;
  readonly onBlur: () => void;
}

export interface TargetSelectorsProps {
  readonly workspace: WorkspaceTargetController;
  readonly folder: FolderTargetController;
  /** Branch of a recent session in the selected folder, when one is known. */
  readonly branch?: string | null | undefined;
  readonly harness?: HarnessSummary | undefined;
  readonly approval?: ApprovalControl | undefined;
  /** Optional DOM id prefix when multiple selectors coexist (e.g. gallery previews). */
  readonly idPrefix?: string | undefined;
  /** Drop the chips' outlines when a surrounding surface already frames them. */
  readonly bare?: boolean | undefined;
}

function FolderPickerBody({
  folder,
  closeOnSelect,
  onClose,
  showNewWorktree,
  onNewWorktree,
}: {
  readonly folder: FolderTargetController;
  readonly closeOnSelect: boolean;
  readonly onClose: () => void;
  readonly showNewWorktree: boolean;
  readonly onNewWorktree: () => void;
}) {
  const trimmedCwd = folder.cwd.trim();
  if (folder.browserOpen) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => folder.onBrowserOpenChange(false)}
            className="-ml-1 gap-1 px-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>Back</span>
          </Button>
          <span className="text-ui-xs font-medium text-muted-foreground">Browse folders</span>
        </div>
        <FolderBrowser
          loadDirs={folder.loadDirs}
          createDir={folder.createDir}
          initialPath={trimmedCwd || folder.serverCwd}
          selectedPaths={trimmedCwd ? [trimmedCwd] : []}
          selectCurrentLabel="Use folder"
          onSelect={(picked) => {
            folder.onCwdChange(picked);
            folder.onBrowserOpenChange(false);
            if (closeOnSelect) onClose();
          }}
        />
      </div>
    );
  }
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="new-session-cwd" className="text-ui-xs font-medium text-foreground">
          Working folder
        </Label>
        <Input
          ref={folder.cwdInputRef}
          id="new-session-cwd"
          value={folder.cwd}
          required
          aria-required="true"
          aria-invalid={folder.error !== null ? true : undefined}
          aria-describedby={folder.error !== null ? 'new-session-cwd-error' : undefined}
          onChange={(event) => folder.onCwdChange(event.target.value)}
          onBlur={folder.onBlur}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && trimmedCwd !== '') {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder={folder.serverCwd || '/path/to/project'}
          spellCheck={false}
          autoComplete="off"
          className="h-8 type-identifier touch-or-compact:text-ui-xl"
        />
        {folder.error === null ? null : (
          <p id="new-session-cwd-error" role="alert" className="text-ui-xs text-destructive">
            {folder.error}
          </p>
        )}
      </div>

      {folder.choices.length > 0 ? (
        <div className="space-y-1">
          <div className="text-ui-xs font-medium text-muted-foreground">Recent folders</div>
          <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
            {folder.choices.map((path) => (
              <OptionListItem
                key={path}
                label={folderName(path)}
                description={shortPath(path, 3)}
                descriptionMono
                selected={trimmedCwd === path}
                onClick={() => {
                  folder.onCwdChange(path);
                  if (closeOnSelect) onClose();
                }}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border pt-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => folder.onBrowserOpenChange(true)}
          className="gap-1.5"
        >
          <FolderOpen size={13} aria-hidden="true" />
          <span>Browse…</span>
        </Button>
        {showNewWorktree ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              onClose();
              onNewWorktree();
            }}
            className="gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <GitBranch size={13} aria-hidden="true" />
            <span>New worktree…</span>
          </Button>
        ) : null}
      </div>
    </>
  );
}

function WorkspacePickerBody({
  workspace,
  showNewWorkspaceInput,
  onClose,
}: {
  readonly workspace: WorkspaceTargetController;
  readonly showNewWorkspaceInput: boolean;
  readonly onClose: () => void;
}) {
  if (showNewWorkspaceInput) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="new-session-workspace-name" className="text-ui-xs font-medium text-foreground">
            New workspace
          </Label>
          {workspace.list.length > 0 ? (
            <IconButton
              label="Choose existing workspace"
              variant="ghost"
              size="icon-sm"
              onClick={() => workspace.onToggleCreate(false)}
              className="size-6 touch-or-compact:size-9"
            >
              <X size={12} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
        <Input
          ref={workspace.nameInputRef}
          id="new-session-workspace-name"
          value={workspace.newName}
          required
          aria-required="true"
          aria-invalid={workspace.error !== null ? true : undefined}
          aria-describedby={workspace.error !== null ? 'new-session-workspace-error' : undefined}
          onChange={(event) => workspace.onNewNameChange(event.target.value)}
          onBlur={workspace.onBlur}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && workspace.newName.trim() !== '') {
              event.preventDefault();
              onClose();
            }
          }}
          placeholder="e.g. Work, Personal, Research"
          autoComplete="off"
          className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
        />
        {workspace.error === null ? null : (
          <p id="new-session-workspace-error" role="alert" className="text-ui-xs text-destructive">
            {workspace.error}
          </p>
        )}
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={workspace.newName.trim() === ''}
            onClick={onClose}
          >
            Done
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="text-ui-xs font-medium text-foreground">Workspace</div>
      <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
        {workspace.list.map((ws) => (
          <OptionListItem
            key={ws.id}
            label={ws.name}
            selected={ws.id === workspace.selectedId}
            onClick={() => {
              workspace.onChoose(ws.id);
              onClose();
            }}
          />
        ))}
      </div>
      <div className="border-t border-border pt-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => workspace.onToggleCreate(true)}
          className="w-full justify-start gap-1.5 text-muted-foreground hover:text-foreground"
        >
          <FolderPlus size={13} aria-hidden="true" />
          <span>New workspace…</span>
        </Button>
      </div>
    </>
  );
}

/**
 * Compact top bar above the onboarding/new-session composer for switching
 * the active working folder and workspace via clean inline popovers. Below
 * the compact container breakpoint the two pills collapse into one combined
 * context trigger whose popover edits folder, branch visibility, and workspace.
 */
function folderTooltip(
  error: string | null,
  trimmedCwd: string,
  branch: string | null | undefined,
  workspaceLabel?: string,
): string {
  if (error !== null) return workspaceLabel === undefined ? error : `${error} · ${workspaceLabel}`;
  if (trimmedCwd === '') {
    return workspaceLabel === undefined ? 'Choose working folder' : 'Choose working folder and workspace';
  }
  const suffix = branch ? ` · ⑂ ${branch}` : '';
  return workspaceLabel === undefined
    ? `${trimmedCwd}${suffix}`
    : `${trimmedCwd} · ${workspaceLabel}${suffix}`;
}

/** Folder-picker trigger text: the short path, or what is missing. */
function folderTriggerText(folder: FolderTargetController): string {
  if (folder.error !== null) return 'Folder required';
  const trimmed = folder.cwd.trim();
  // Full-ish path, as the FigCraft context bar shows it (`Folder · /workspace/my-app`).
  return trimmed === '' ? 'Select folder' : shortPath(trimmed, 2);
}

/** The phone's single stacked trigger card for folder, workspace and approval. */
function ContextTriggerCard({
  folder,
  workspaceError,
  workspaceLabel,
  branch,
  harness,
  approval,
  onOpen,
}: Pick<TargetSelectorsProps, 'folder' | 'branch' | 'harness' | 'approval'> & {
  readonly workspaceError: string | null;
  readonly workspaceLabel: string;
  readonly onOpen: () => void;
}) {
  const trimmedCwd = folder.cwd.trim();
  const folderTriggerLabel = folderTriggerText(folder);
  return (
    <Button
      type="button"
      data-ui="new-session-context-trigger"
      variant="outline"
      size="sm"
      aria-label={`Working folder and workspace: ${folderTriggerLabel}, ${workspaceLabel}${harness ? `, ${harness.label}` : ''}`}
      title={folderTooltip(folder.error, trimmedCwd, branch, workspaceLabel)}
      onClick={onOpen}
      className={cn(
        'flex h-auto min-h-14 w-full min-w-0 items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-2.5 text-left font-normal shadow-none active:bg-accent/50 @[480px]/thread:hidden',
        folder.error !== null || workspaceError !== null ? 'text-destructive' : '',
      )}
    >
      {harness === undefined ? null : (
        <HarnessGlyph adapterId={harness.id} size={18} className="shrink-0 text-foreground" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui-sm font-medium text-foreground">
          {`Workspace · ${workspaceLabel}`}
        </span>
        {/* Folder, branch and approval. The harness is named once, on the composer. */}
        <span
          className={cn(
            'block truncate text-ui-xs',
            folder.error !== null ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {[
            branch ? `${folderTriggerLabel} (${branch})` : folderTriggerLabel,
            approval
              ? `Approval: ${approval.choices.find((c) => c.id === approval.selectedId)?.name ?? approval.selectedId}`
              : null,
          ]
            .filter((part): part is string => part !== null && part !== '')
            .join(' · ')}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-ui-xs font-medium text-muted-foreground">
        <span>Setup</span>
        <CaretRight size={13} aria-hidden="true" />
      </span>
    </Button>
  );
}

export const TargetSelectors = defineSurface('onboarding.targets', TargetSelectorsView);

function TargetSelectorsView({
  workspace,
  folder,
  branch,
  harness,
  approval,
  idPrefix = 'new-session',
  bare = false,
}: TargetSelectorsProps) {
  const [combinedOpen, setCombinedOpen] = useState(false);
  const trimmedCwd = folder.cwd.trim();
  const folderTriggerLabel = folderTriggerText(folder);
  const showNewWorkspaceInput = workspace.list.length === 0 || workspace.creating;
  const workspaceLabel = showNewWorkspaceInput
    ? workspace.newName.trim() || 'New workspace'
    : (workspace.selected?.name ?? 'Select workspace');
  const showNewWorktree =
    workspace.onCreateWorktree !== undefined && workspace.selected !== undefined && trimmedCwd !== '';
  const triggerNewWorktree = (): void => {
    if (workspace.selected !== undefined) workspace.onCreateWorktree?.(workspace.selected);
  };

  // Inside the composer's tab the chips are plain: the tab is their outline.
  const chipVariant = bare ? 'ghost' : 'outline';
  return (
    <div
      className={cn(
        'flex w-full min-w-0 flex-nowrap items-center justify-start gap-1.5 @[480px]/thread:w-auto',
        bare ? '@[480px]/thread:gap-0.5' : '@[480px]/thread:shrink-0',
      )}
    >
      <ContextTriggerCard
        folder={folder}
        workspaceError={workspace.error}
        workspaceLabel={workspaceLabel}
        branch={branch}
        harness={harness}
        approval={approval}
        onOpen={() => setCombinedOpen(true)}
      />

      {combinedOpen ? (
        <Suspense fallback={null}>
          <LazySetupSheet
            open
            onClose={() => setCombinedOpen(false)}
            workspaceLabel={workspaceLabel}
            renderWorkspace={(done) => (
              <WorkspacePickerBody
                workspace={workspace}
                showNewWorkspaceInput={showNewWorkspaceInput}
                onClose={done}
              />
            )}
            folder={folder}
            approval={approval}
            onNewWorktree={showNewWorktree ? triggerNewWorktree : undefined}
          />
        </Suspense>
      ) : null}

      <Popover open={workspace.popoverOpen} onOpenChange={workspace.onPopoverOpenChange}>
        <PopoverTrigger
          id={`${idPrefix}-workspace-trigger`}
          variant={chipVariant}
          size="xs"
          aria-label={`Workspace: ${workspaceLabel}`}
          className={cn(
            'hidden h-7.5 max-w-56 shrink-0 gap-1 rounded-lg px-2 text-ui-xs font-normal text-foreground touch-or-compact:h-9 coarse:h-11 hover:text-foreground @[480px]/thread:inline-flex',
            workspace.error !== null ? 'text-destructive' : '',
          )}
        >
          <Folders size={13} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="truncate">{workspaceLabel}</span>
          <CaretDown size={10} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="max-h-112 popover-max-h w-76 popover-max-w space-y-2.5 overflow-y-auto overscroll-contain p-3"
        >
          <WorkspacePickerBody
            workspace={workspace}
            showNewWorkspaceInput={showNewWorkspaceInput}
            onClose={() => workspace.onPopoverOpenChange(false)}
          />
        </PopoverContent>
      </Popover>

      <Popover
        open={folder.popoverOpen}
        onOpenChange={(open) => {
          folder.onPopoverOpenChange(open);
          if (!open) folder.onBrowserOpenChange(false);
        }}
      >
        <PopoverTrigger
          id={`${idPrefix}-folder-trigger`}
          variant={chipVariant}
          size="xs"
          aria-label={`Working folder: ${folderTriggerLabel}`}
          title={folderTooltip(folder.error, trimmedCwd, branch)}
          className={cn(
            'hidden h-7.5 max-w-72 shrink-0 gap-1 rounded-lg px-2 text-ui-xs font-normal text-foreground touch-or-compact:h-9 coarse:h-11 hover:text-foreground @[480px]/thread:inline-flex',
            folder.error !== null ? 'text-destructive' : '',
          )}
        >
          <FolderOpen size={13} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="truncate">
            {folder.error !== null ? (
              'Folder required · Choose'
            ) : (
              <span className="type-identifier">{folderTriggerLabel}</span>
            )}
          </span>
          {branch ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground/75">
              <GitBranch size={11} className="shrink-0" aria-hidden="true" />
              <span className="max-w-20 truncate type-identifier">{branch}</span>
            </span>
          ) : null}
          <CaretDown size={10} className="shrink-0 opacity-65" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="bottom"
          align="start"
          className="max-h-112 popover-max-h w-120 popover-max-w space-y-2.5 overflow-y-auto overscroll-contain p-3"
        >
          <FolderPickerBody
            folder={folder}
            closeOnSelect
            onClose={() => folder.onPopoverOpenChange(false)}
            showNewWorktree={showNewWorktree}
            onNewWorktree={triggerNewWorktree}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
