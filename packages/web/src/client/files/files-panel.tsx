import { classifyFile, type Session } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { Badge, Button, EmptyState, Overridable } from '@dirijen/web-sdk/ui';
import { FolderOpen } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { ResizableSplitPane } from '../components/resizable-split-pane.tsx';
import { useGitApi } from '../hooks/app-context.tsx';
import { openFileSignal, openGitDiffSignal } from '../lib/shell-signals.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../lib/viewport.ts';
import { InspectorNoSessionState } from '../panels/inspector-empty-state.tsx';
import { FileBrowser } from './file-browser.tsx';
import { FilePreview, type FileRef } from './file-preview.tsx';

interface FilesPanelProps {
  session: Session | undefined;
}

/**
 * Session-scoped Files explorer & interactive preview panel.
 * Automatically adapts between a 2-column IDE split (preview left, tree right)
 * when wide and a single-pane drill-down when narrow.
 */
export function FilesPanel({ session }: FilesPanelProps) {
  const compact = useCompactViewport();
  const gitApi = useGitApi();
  const { ref: containerRef, wide: splitWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);
  const canSplit = !compact && splitWide;

  const [selected, setSelected] = useState<FileRef | null>(null);
  const [browserPath, setBrowserPath] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [dirtyStatusByPath, setDirtyStatusByPath] = useState<ReadonlyMap<string, string>>(() => new Map());

  // Reset open selection when switching sessions, and honor any cross-panel open target.
  useEffect(() => {
    const sid = session?.id;
    const pending = sid !== undefined ? openFileSignal.consumePending(sid) : null;
    if (pending !== null) {
      const name = pending.path.split('/').pop() ?? pending.path;
      setSelected({ path: pending.path, name, fileKind: classifyFile(name) });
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
      const name = target.path.split('/').pop() ?? target.path;
      setSelected({ path: target.path, name, fileKind: classifyFile(name) });
    });
  }, [session?.id]);

  useEffect(() => {
    if (session?.id === undefined) {
      setDirtyStatusByPath(new Map());
      return;
    }
    let cancelled = false;
    void gitApi
      .gitStatus(session.id, { mode: 'uncommitted' })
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
  }, [gitApi, session?.id]);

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
      <Overridable
        id="files.preview.empty"
        props={{ sessionId: session.id, dirtyCount: dirtyStatusByPath.size }}
        fallback={() => (
          <div className="flex h-full items-center justify-center bg-background p-6">
            <EmptyState
              variant="watermark"
              icon={<FolderOpen size={28} aria-hidden="true" />}
              title="Select a file to preview"
              action={
                railCollapsed && canSplit ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setRailCollapsed(false)}>
                    Show file browser
                  </Button>
                ) : undefined
              }
              shortcuts={[{ label: 'Mention lines in chat', keys: ['@'] }]}
            >
              {dirtyQuickPicks.length === 0 ? null : (
                <div className="mx-auto w-full max-w-xs space-y-0.5">
                  <p className="px-2 pb-1 text-left text-ui-2xs font-medium text-muted-foreground">
                    Modified files
                  </p>
                  {dirtyQuickPicks.map(([path, status]) => {
                    const name = path.split('/').pop() ?? path;
                    return (
                      <Button
                        key={path}
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-ui="files-preview-quick-pick"
                        data-path={path}
                        onClick={() => setSelected({ path, name, fileKind: classifyFile(name) })}
                        className="h-auto min-h-8 w-full justify-start gap-2 rounded-md px-2 text-left font-mono text-ui-xs font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground touch-or-compact:min-h-10"
                        title={path}
                      >
                        <Badge variant="warning-subtle" size="xs" mono className="shrink-0">
                          {status}
                        </Badge>
                        <span className="min-w-0 flex-1 truncate">{path}</span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </EmptyState>
          </div>
        )}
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
        <Overridable
          id="files.panel.layout"
          props={{
            session,
            selected,
            railCollapsed,
            onToggleRail: () => setRailCollapsed((c) => !c),
          }}
          fallback={() => (
            <ResizableSplitPane
              storageKey="dirijen-web:files-split:v1"
              groupId="files-split"
              defaultPrimaryPct={32}
              minPrimaryPct={20}
              maxPrimaryPct={55}
              minSecondaryPct={35}
              primaryCollapsed={railCollapsed}
              primary={browserNode}
              secondary={previewNode}
              separatorLabel="Resize files browser and preview"
            />
          )}
        />
      ) : selected === null ? (
        browserNode
      ) : (
        previewNode
      )}
    </div>
  );
}
