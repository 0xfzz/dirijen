import { InspectorPresentationProvider, ListFrame } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { FileBrowser } from '../../files/file-browser.tsx';
import type { FileRef } from '../../files/file-preview.tsx';
import { GitDiffView } from '../../git/git-diff-view.tsx';
import { GitFileList } from '../../git/git-file-list.tsx';
import { gitPanelSummary, groupGitPanelFiles } from '../../git/git-panel-view.ts';
import { CommentCard } from '../../git/review/comment-card.tsx';
import { CommentEditor } from '../../git/review/comment-editor.tsx';
import { HarnessCard } from '../../harnesses/harness-card.tsx';
import { DetailPanel } from '../../panels/detail-panel.tsx';
import { OverviewPanel } from '../../panels/overview-panel.tsx';
import { PluginCard } from '../../plugins/plugin-card.tsx';
import {
  GALLERY_ATTENTION_REQUESTS,
  GALLERY_CWD,
  GALLERY_MANAGED_ADAPTER,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
  GALLERY_WORKSPACE,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import {
  GalleryViewportFrame,
  GIT_FILE,
  GIT_FILES,
  GIT_PARSED_PATCH,
  GIT_PATCH_TEXT,
  GIT_REVIEW_COMMENTS,
  noAnswer,
  pluginSnapshot,
} from '../gallery-workspace-shared.tsx';

export function InspectorSectionPreview() {
  const [path, setPath] = useState('');
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState('');
  const [pluginSettings, setPluginSettings] = useState<Record<string, unknown>>({ density: 'compact' });
  const [harnessSettings, setHarnessSettings] = useState<Record<string, unknown>>(
    GALLERY_MANAGED_ADAPTER.settings,
  );
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  return (
    <GallerySection
      id="workspace-inspector"
      title="Inspector, Files, Git, Plugins & Harnesses"
      description="The exact detail-panel tab strip, overview facts, interactive file browser, git file list/diff, plugin card, and managed harness card."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <DetailPanel
            session={GALLERY_SESSION}
            workspace={GALLERY_WORKSPACE}
            messages={[...GALLERY_MESSAGES]}
            pending={[...GALLERY_ATTENTION_REQUESTS]}
            tab="overview"
            onSelectTab={noAnswer}
          />
          <InspectorPresentationProvider value={{ presentation: 'sheet', overlay: true }}>
            <DetailPanel
              session={GALLERY_SESSION}
              workspace={GALLERY_WORKSPACE}
              messages={[...GALLERY_MESSAGES]}
              pending={[...GALLERY_ATTENTION_REQUESTS]}
              tab="overview"
              overlay
              onSelectTab={noAnswer}
              onClose={noAnswer}
            />
          </InspectorPresentationProvider>
          <div className="rounded-lg border border-border bg-card/40">
            <OverviewPanel session={undefined} workspace={undefined} waiting={[]} />
          </div>
          <FileBrowser
            sessionId={GALLERY_SESSION_ID}
            root={GALLERY_CWD}
            path={path}
            onPathChange={setPath}
            hidden={hidden}
            onHiddenChange={setHidden}
            query={query}
            onQueryChange={setQuery}
            onOpenFile={(_file: FileRef) => {}}
          />
          <GitFileList
            mode="uncommitted"
            activeCommit={undefined}
            snapshot={{
              files: GIT_FILES,
              patches: GIT_PATCH_TEXT,
              fragments: [],
              loading: false,
              message: null,
            }}
            summary={gitPanelSummary(GIT_FILES)}
            fileFilter=""
            onFileFilterChange={noAnswer}
            filteredFiles={GIT_FILES}
            groupedFiles={groupGitPanelFiles(GIT_FILES)}
            selectedPath={GIT_FILE.path}
            onOpenCommitChooser={noAnswer}
            onSelectFile={noAnswer}
            onMentionFile={noAnswer}
            onRefresh={noAnswer}
          />
          {GIT_REVIEW_COMMENTS.map((placed) => (
            <CommentCard
              key={placed.comment.id}
              placed={placed}
              showPath={placed.location.state === 'stale'}
              onSave={noAnswer}
              onRemove={noAnswer}
            />
          ))}
          <CommentEditor
            label="Comment on a diff line"
            value=""
            submitLabel="Add comment"
            onChange={noAnswer}
            onSubmit={noAnswer}
            onCancel={noAnswer}
          />
          <GitDiffView
            file={GIT_FILE}
            patch={GIT_PARSED_PATCH}
            fragment={undefined}
            patchLoading={false}
            scope={{ sessionId: GALLERY_SESSION_ID, mode: 'uncommitted' }}
            cwd={GALLERY_CWD}
            commitShortSha={null}
            showBack={false}
            hasNext={false}
            hasPrev={false}
            onBack={noAnswer}
            onNext={noAnswer}
            onPrev={noAnswer}
          />
          <ListFrame className="px-4 py-1">
            <PluginCard
              plugin={pluginSnapshot}
              index={0}
              totalCount={1}
              currentSettings={pluginSettings}
              touchedSettings={touched}
              attempted={false}
              saving={false}
              saved={false}
              onMove={async () => {}}
              onUninstall={async () => {}}
              onToggle={async () => {}}
              onSaveSettings={async () => {}}
              onSettingChange={(_id, key, value) => setPluginSettings((prev) => ({ ...prev, [key]: value }))}
              onSettingTouch={(_id, key) => setTouched((prev) => ({ ...prev, [key]: true }))}
            />
            <HarnessCard
              harness={GALLERY_MANAGED_ADAPTER}
              currentSettings={harnessSettings}
              touchedSettings={touched}
              attempted={false}
              busy={false}
              saving={false}
              saved={false}
              onToggle={async () => {}}
              onReload={async () => {}}
              onProbe={async () => {}}
              onUninstall={async () => {}}
              onSaveSettings={async () => {}}
              onSettingChange={(_id, key, value) => setHarnessSettings((prev) => ({ ...prev, [key]: value }))}
              onSettingTouch={(_id, key) => setTouched((prev) => ({ ...prev, [key]: true }))}
            />
          </ListFrame>
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
