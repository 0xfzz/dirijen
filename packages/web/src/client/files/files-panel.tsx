import type { Session } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { EmptyState, SegmentedControl } from '@dirijen/web-sdk/ui';
import { FolderOpen } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../lib/viewport.ts';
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
  const { ref: containerRef, wide: splitWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);

  const [selected, setSelected] = useState<FileRef | null>(null);
  const [mobilePane, setMobilePane] = useState<'preview' | 'browser'>('preview');
  const [browserPath, setBrowserPath] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Reset open selection when switching sessions
  useEffect(() => {
    void session?.id;
    setSelected(null);
    setBrowserPath('');
    setSearchQuery('');
    setMobilePane('preview');
  }, [session?.id]);

  if (session === undefined) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <EmptyState
          size="compact"
          surface="card"
          icon={<FolderOpen size={18} aria-hidden="true" />}
          title="No chat selected"
          hint="Select or start a conversation to browse its workspace files."
        />
      </div>
    );
  }

  const handleOpenFile = (file: FileRef): void => {
    setSelected(file);
    setMobilePane('preview');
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
      onOpenFile={handleOpenFile}
    />
  );

  const previewNode =
    selected === null ? (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          size="compact"
          surface="card"
          icon={<FolderOpen size={18} aria-hidden="true" />}
          title="Select a file to preview"
          hint="Browse folders or search filenames on the right. Highlight lines in source files to mention them in your prompt."
        />
      </div>
    ) : (
      <FilePreview
        sessionId={session.id}
        root={session.cwd}
        file={selected}
        showBack={!splitWide}
        onBack={() => {
          setSelected(null);
          setMobilePane('browser');
        }}
      />
    );

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="files-panel">
      {!splitWide && selected !== null && compact ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
          <SegmentedControl
            fullWidth
            size="xs"
            aria-label="Files view"
            value={mobilePane}
            onValueChange={setMobilePane}
            options={[
              { value: 'preview', label: selected.name, title: selected.name },
              { value: 'browser', label: 'Directory' },
            ]}
          />
        </div>
      ) : null}

      {splitWide ? (
        <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col">{previewNode}</div>
          <div className="flex w-[36%] max-w-76 min-w-48 shrink-0 flex-col border-l border-border">
            {browserNode}
          </div>
        </div>
      ) : selected === null ? (
        browserNode
      ) : compact && mobilePane === 'browser' ? (
        browserNode
      ) : (
        previewNode
      )}
    </div>
  );
}
