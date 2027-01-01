import { classifyFile, type Session, type Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { Badge, Button, defineSurface, EmptyState } from '@dirijen/web-sdk/ui';
import { FolderOpen } from '@phosphor-icons/react';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { ResizableSplitPane } from '../components/resizable-split-pane.tsx';
import { useGitApi } from '../hooks/app-context.tsx';
import { openFileSignal, openGitDiffSignal } from '../lib/shell-signals.ts';
import { FILES_SPLIT_STORAGE_KEY } from '../lib/storage-keys.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../lib/viewport.ts';
import { InspectorNoSessionState } from '../panels/inspector-empty-state.tsx';
import { FileBrowser } from './file-browser.tsx';
import { dirtyBadgeVariant } from './file-browser-parts.tsx';
import { FilePreview, type FileRef } from './file-preview.tsx';

interface FilesPanelProps {
  session: Session | undefined;
  workspace?: Workspace | undefined;
}

/** Modified files under the session's workspace, keyed by path; empty when git is unavailable. */
function useDirtyStatusByPath(sessionId: string | undefined): ReadonlyMap<string, string> {
  const gitApi = useGitApi();
  const [dirtyStatusByPath, setDirtyStatusByPath] = useState<ReadonlyMap<string, string>>(() => new Map());

  useEffect(() => {
    if (sessionId === undefined) {
      setDirtyStatusByPath(new Map());
      return;
    }
    let cancelled = false;
    void gitApi
      .gitStatus(sessionId, { mode: 'uncommitted' })
      .then((res) => {
        if (cancelled || res.state === 'error') return;
        const map = new Map<string, string>();
        for (const row of res.files) {
          map.set(row.path, row.untracked ? '?' : row.status);
        }
        setDirtyStatusByPath(map);
      })
      .catch(() => {
        if (!cancelled) setDirtyStatusByPath(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [gitApi, sessionId]);

  return dirtyStatusByPath;
}

function fileRefForPath(path: string): FileRef {
  const name = path.split('/').pop() ?? path;
  return { path, name, fileKind: classifyFile(name) };
}

/** Watermark shown in the preview pane before a file is picked; offers modified files as quick picks. */
function PreviewEmptyState({
  dirtyQuickPicks,
  showRailToggle,
  onShowRail,
  onPickFile,
}: {
  readonly dirtyQuickPicks: ReadonlyArray<readonly [string, string]>;
  readonly showRailToggle: boolean;
  readonly onShowRail: () => void;
  readonly onPickFile: (path: string) => void;
}) {
  return (
    <div className="flex h-full items-center justify-center bg-background p-6">
      <EmptyState
        variant="watermark"
        icon={<FolderOpen size={28} aria-hidden="true" />}
        title="Select a file to preview"
        action={
          showRailToggle ? (
            <Button type="button" variant="outline" size="sm" onClick={onShowRail}>
              Show file browser
            </Button>
          ) : undefined
        }
        shortcuts={[{ label: 'Mention lines in chat', keys: ['@'] }]}
      >
        {dirtyQuickPicks.length === 0 ? null : (
          <div className="mx-auto w-full max-w-xs space-y-0.5">
            <p className="px-2 pb-1 text-left text-ui-xs font-medium text-muted-foreground">Modified files</p>
            {dirtyQuickPicks.map(([path, status]) => (
              <Button
                key={path}
                type="button"
                variant="ghost"
                size="xs"
                data-ui="files-preview-quick-pick"
                data-path={path}
                onClick={() => onPickFile(path)}
                className="h-auto min-h-8 w-full justify-start gap-2 rounded-md px-2 text-left type-identifier text-muted-foreground hover:bg-accent/50 hover:text-foreground touch-or-compact:min-h-10"
                title={path}
              >
                <Badge variant={dirtyBadgeVariant(status)} size="xs" mono className="shrink-0">
                  {status}
                </Badge>
                <span className="min-w-0 flex-1 truncate">{path}</span>
              </Button>
            ))}
          </div>
        )}
      </EmptyState>
    </div>
  );
}

interface FilesLayoutProps {
  readonly session: Session;
  readonly selected: FileRef | null;
  readonly railCollapsed: boolean;
  readonly onToggleRail: () => void;
  readonly primary: ReactNode;
  readonly secondary: ReactNode;
}

function FilesLayout({ railCollapsed, primary, secondary }: FilesLayoutProps) {
  return (
    <ResizableSplitPane
      storageKey={FILES_SPLIT_STORAGE_KEY}
      groupId="files-split"
      primaryCollapsed={railCollapsed}
      primary={primary}
      secondary={secondary}
      separatorLabel="Resize files browser and preview"
    />
  );
}

const FilesLayoutSurface = defineSurface('files.panel.layout', FilesLayout);
const PreviewEmptySurface = defineSurface(
  'files.preview.empty',
  ({
    sessionId: _sessionId,
    dirtyCount: _dirtyCount,
    ...state
  }: ComponentProps<typeof PreviewEmptyState> & {
    readonly sessionId: string;
    readonly dirtyCount: number;
  }) => <PreviewEmptyState {...state} />,
);

export const FilesPanel = defineSurface('files.panel', FilesPanelView);

/**
 * Session-scoped Files explorer & interactive preview panel.
 * Automatically adapts between a 2-column IDE split (preview left, tree right)
 * when wide and a single-pane drill-down when narrow.
 */
function FilesPanelView({ session }: FilesPanelProps) {
  const compact = useCompactViewport();
  const { ref: containerRef, wide: splitWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);
  const canSplit = !compact && splitWide;

  const [selected, setSelected] = useState<FileRef | null>(null);
  const [browserPath, setBrowserPath] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [railCollapsed, setRailCollapsed] = useState(false);
  const dirtyStatusByPath = useDirtyStatusByPath(session?.id);

  // Reset open selection when switching sessions, and honor any cross-panel open target.
  useEffect(() => {
    const sid = session?.id;
    const pending = sid !== undefined ? openFileSignal.consumePending(sid) : null;
    if (pending !== null) {
      setSelected(fileRefForPath(pending.path));
    } else {
      setSelected(null);
    }
    setBrowserPath('');
    setSearchQuery('');
    setRailCollapsed(false);
  }, [session?.id]);

  useEffect(() => {
    if (session?.id === undefined) return;
    return openFileSignal.subscribe((target) => {
      if (target.sessionId !== session.id) return;
      openFileSignal.consumePending(session.id);
      setSelected(fileRefForPath(target.path));
    });
  }, [session?.id]);

  if (session === undefined) {
    return (
      <InspectorNoSessionState
        panelId="files"
        icon={<FolderOpen size={28} aria-hidden="true" />}
        hint="Select or start a conversation to browse its workspace files."
      />
    );
  }

  const handleOpenFile = (file: FileRef): void => {
    setSelected(file);
  };

  const browserNode = (
    <FileBrowser
      sessionId={session.id}
      root={session.cwd}
      selectedPath={selected?.path}
      path={browserPath}
      onPathChange={setBrowserPath}
      hidden={showHidden}
      onHiddenChange={setShowHidden}
      query={searchQuery}
      onQueryChange={setSearchQuery}
      dirtyStatusByPath={dirtyStatusByPath}
      onOpenFile={handleOpenFile}
    />
  );

  const dirtyQuickPicks = [...dirtyStatusByPath.entries()].slice(0, 3);

  const previewNode =
    selected === null ? (
      <PreviewEmptySurface
        sessionId={session.id}
        dirtyCount={dirtyStatusByPath.size}
        dirtyQuickPicks={dirtyQuickPicks}
        showRailToggle={railCollapsed && canSplit}
        onShowRail={() => setRailCollapsed(false)}
        onPickFile={(path) => setSelected(fileRefForPath(path))}
      />
    ) : (
      <FilePreview
        sessionId={session.id}
        root={session.cwd}
        file={selected}
        showBack={!canSplit}
        showRailToggle={canSplit}
        railCollapsed={railCollapsed}
        onToggleRail={() => setRailCollapsed((c) => !c)}
        dirtyStatus={dirtyStatusByPath.get(selected.path)}
        onViewGitDiff={
          dirtyStatusByPath.has(selected.path)
            ? () => openGitDiffSignal.request({ sessionId: session.id, path: selected.path })
            : undefined
        }
        onBack={() => {
          setSelected(null);
          setRailCollapsed(false);
        }}
      />
    );

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="files-panel">
      {canSplit ? (
        <FilesLayoutSurface
          session={session}
          selected={selected}
          railCollapsed={railCollapsed}
          onToggleRail={() => setRailCollapsed((c) => !c)}
          primary={browserNode}
          secondary={previewNode}
        />
      ) : selected === null ? (
        browserNode
      ) : (
        previewNode
      )}
    </div>
  );
}
