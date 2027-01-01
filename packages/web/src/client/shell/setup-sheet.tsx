/**
 * Phone setup for a new chat: where it runs and which mode it starts in. The
 * assistant and model are picked in the composer just below, so not here.
 */
import { defineSurface, OptionListItem, Sheet } from '@dirijen/web-sdk/ui';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { SheetMenu, type SheetMenuPage, sheetMenuSize } from '../components/sheet-menu.tsx';
import type { ApprovalControl } from '../thread/new-session/compact-setup-summary.ts';
import type { FolderTargetController } from '../thread/new-session/target-selectors.tsx';
import { FolderRecents } from './folder-recents.tsx';

// The folder browser only opens on demand, so its chunk loads with the first visit.
const LazyFolderManager = lazy(() =>
  import('./folder-manager.tsx').then((mod) => ({ default: mod.FolderManager })),
);

export interface SetupSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly workspaceLabel: string;
  /** The workspace chooser; `done` returns to the menu. */
  readonly renderWorkspace: (done: () => void) => ReactNode;
  readonly folder: FolderTargetController;
  readonly approval: ApprovalControl | undefined;
  readonly onNewWorktree: (() => void) | undefined;
}

function FolderPage({
  folder,
  onDone,
  onNewWorktree,
}: {
  readonly folder: FolderTargetController;
  readonly onDone: () => void;
  readonly onNewWorktree: (() => void) | undefined;
}) {
  if (!folder.browserOpen) {
    return <FolderRecents folder={folder} onDone={onDone} onNewWorktree={onNewWorktree} />;
  }
  return (
    <Suspense fallback={null}>
      <LazyFolderManager
        folder={folder}
        onUse={(picked) => {
          folder.onCwdChange(picked);
          folder.onBrowserOpenChange(false);
          onDone();
        }}
      />
    </Suspense>
  );
}

function ApprovalPage({
  approval,
  onDone,
}: {
  readonly approval: ApprovalControl;
  readonly onDone: () => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {approval.choices.map((choice) => (
        <OptionListItem
          key={choice.id}
          label={choice.name ?? choice.id}
          selected={choice.id === approval.selectedId}
          onClick={() => {
            approval.onSelect(choice.id);
            onDone();
          }}
        />
      ))}
    </div>
  );
}

export const SetupSheet = defineSurface('shell.setupSheet', SetupSheetView);

function SetupSheetView({
  open,
  onClose,
  workspaceLabel,
  renderWorkspace,
  folder,
  approval,
  onNewWorktree,
}: SetupSheetProps) {
  const [page, setPage] = useState<string | null>(null);
  const toMenu = (): void => {
    folder.onBrowserOpenChange(false);
    setPage(null);
  };
  // Back from the browser returns to the recent folders, not all the way to the menu.
  const openPage = (next: string | null): void => {
    if (next === null && folder.browserOpen) folder.onBrowserOpenChange(false);
    else setPage(next);
  };
  const close = (): void => {
    toMenu();
    onClose();
  };
  const current = folder.cwd.trim();
  const pages: readonly SheetMenuPage[] = [
    {
      id: 'workspace',
      label: 'Workspace',
      value: workspaceLabel,
      content: <div className="space-y-2 px-2.5">{renderWorkspace(toMenu)}</div>,
    },
    {
      id: 'folder',
      label: folder.browserOpen ? 'Browse' : 'Folder',
      value: folder.error !== null ? 'Required' : current === '' ? 'Choose' : shortPath(current, 1),
      fill: true,
      content: (
        <FolderPage
          folder={folder}
          onDone={toMenu}
          onNewWorktree={
            onNewWorktree === undefined
              ? undefined
              : () => {
                  close();
                  onNewWorktree();
                }
          }
        />
      ),
    },
    ...(approval === undefined || approval.choices.length === 0
      ? []
      : [
          {
            id: 'approval',
            label: 'Approval',
            value:
              approval.choices.find((choice) => choice.id === approval.selectedId)?.name ??
              approval.selectedId,
            content: <ApprovalPage approval={approval} onDone={toMenu} />,
          },
        ]),
  ];

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      side="bottom"
      size={sheetMenuSize(pages, page)}
      aria-label="New chat setup"
    >
      <SheetMenu
        title="Setup"
        closeLabel="Close setup sheet"
        onClose={close}
        pages={pages}
        openId={page}
        onOpenPage={openPage}
      />
    </Sheet>
  );
}
